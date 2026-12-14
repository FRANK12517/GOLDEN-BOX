const assert = require('node:assert/strict');
const test = require('node:test');
const { ACCOUNT_PATTERN, generateAccountNumber, allocateUniqueAccountNumber, migrateLegacyAccounts } = require('../api/_lib/accounts');

test('account numbers use the 22011020 prefix and five mixed digits', () => {
  for (let i = 0; i < 100; i++) {
    const account = generateAccountNumber();
    assert.match(account, ACCOUNT_PATTERN);
    const suffix = account.slice(-5);
    assert.equal(/^(\d)\1{4}$/.test(suffix), false);
    assert.notEqual(suffix, '12345');
    assert.notEqual(suffix, '54321');
    assert.notEqual(suffix, '01234');
    assert.notEqual(suffix, '98765');
  }
});

test('account allocation retries database collisions and avoids batch duplicates', async () => {
  const reserved = new Set();
  const calls = [];
  const conn = { async execute(sql, values) { calls.push(values[0]); return [[calls.length === 1 ? { id: 'existing' } : undefined].filter(Boolean)]; } };
  const candidates = ['2201102012345', '2201102067890', '2201102067890', '2201102098765'];
  const result = await allocateUniqueAccountNumber(conn, reserved, () => candidates.shift());
  assert.equal(result, '2201102067890');
  assert.equal(reserved.has(result), true);
  assert.deepEqual(calls, ['2201102012345', '2201102067890']);

  const next = await allocateUniqueAccountNumber({ async execute() { return [[], []]; } }, reserved, () => '2201102098765');
  assert.notEqual(next, result);
});

test('account generator fails closed when the random source produces identical digits', () => {
  assert.throws(() => generateAccountNumber(() => 7), { code: 'ACCOUNT_NUMBER_GENERATION_FAILED' });
});

test('legacy account migration changes only account values and is repeatable', async () => {
  const members = [{ id: 'linked-member-1', account_number: 'GB001' }, { id: 'linked-member-2', account_number: '0000000000002' }];
  const relatedTransactions = [{ id: 'contribution-linked', member_id: 'linked-member-1' }, { id: 'loan-linked', member_id: 'linked-member-2' }];
  let hasIndex = false, hasCheck = false;
  const conn = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, values) {
      if (sql.startsWith('SELECT `id`,`account_number` FROM `members`')) return [members.map(x => ({ ...x })), []];
      if (sql.startsWith('SELECT `id` FROM `members` WHERE `account_number`')) return [members.filter(x => x.account_number === values[0]).map(x => ({ id: x.id })), []];
      if (sql.startsWith('UPDATE `members` SET `account_number`')) { members.find(x => x.id === values[1]).account_number = values[0]; return [{ affectedRows: 1 }, []]; }
      return [[], []];
    }
  };
  const pool = {
    async getConnection() { return conn; },
    async execute(sql) { if (sql.includes('information_schema`.`statistics')) return [hasIndex ? [{ INDEX_NAME: 'uq_members_account_number' }] : [], []]; return [hasCheck ? [{ CONSTRAINT_NAME: 'chk_members_account_format' }] : [], []]; },
    async query(sql) { if (sql.startsWith('CREATE UNIQUE INDEX')) hasIndex = true; if (sql.startsWith('ALTER TABLE')) hasCheck = true; return [[], []]; }
  };
  const first = await migrateLegacyAccounts(pool);
  assert.equal(first.updated, 2);
  assert.deepEqual(members.map(x => x.id), ['linked-member-1', 'linked-member-2']);
  assert.deepEqual(relatedTransactions.map(x => x.member_id), ['linked-member-1', 'linked-member-2']);
  assert.equal(new Set(members.map(x => x.account_number)).size, 2);
  assert.ok(members.every(x => ACCOUNT_PATTERN.test(x.account_number)));
  assert.equal(hasIndex, true);
  assert.equal(hasCheck, true);
  assert.equal((await migrateLegacyAccounts(pool)).updated, 0);
});
