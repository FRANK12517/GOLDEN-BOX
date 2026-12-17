const assert = require('node:assert/strict');
const test = require('node:test');
const { cents, bufferByMonth, evenSplit, validateSettlementEntries, rankTopContributors } = require('../api/_lib/buffer-approval');
const { ensureBufferApprovalSchema } = require('../api/_lib/buffer-approvals');

test('percentage buffer calculation follows monthly Interest sharing rounds', () => {
  const result = bufferByMonth([
    { month: '2026-11', gross_interest: '100.03' },
    { month: '2026-12', gross_interest: '50.09' }
  ], 'pct', '10.00');
  assert.equal(result.base_cents, 15012n);
  assert.equal(result.calculated_cents, 1501n);
  assert.deepEqual(result.periods.map(period => period.buffer_amount), ['10.00', '5.01']);
});

test('fixed GHC buffer is capped per month at the received interest base', () => {
  const result = bufferByMonth([
    { month: '2026-11', gross_interest: '20.00' },
    { month: '2026-12', gross_interest: '100.00' }
  ], 'amt', '50.00');
  assert.equal(result.calculated_cents, 7000n);
  assert.deepEqual(result.periods.map(period => period.buffer_amount), ['20.00', '50.00']);
});

test('even settlements split cents exactly and allocate remainder deterministically', () => {
  assert.deepEqual(evenSplit(cents('10.00'), 3), ['3.34', '3.33', '3.33']);
  assert.deepEqual(evenSplit(cents('0.02'), 3), ['0.01', '0.01', '0.00']);
});

test('settlement validation supports registered and typed recipients and enforces exact totals', () => {
  assert.deepEqual(validateSettlementEntries([{ member_id: 'm1' }, { name: 'External Person' }], 1001n).map(row => row.amount), ['5.01', '5.00']);
  assert.throws(() => validateSettlementEntries([{ name: 'A', amount: '3.00' }, { name: 'B', amount: '6.99' }], 1000n), /add up exactly/);
  assert.throws(() => validateSettlementEntries([{ member_id: 'm1', name: 'Spoofed' }], 100n), /not both/);
  assert.throws(() => validateSettlementEntries([{ member_id: 'm1' }, { member_id: 'm1' }], 100n), /only once/);
});

test('top three contributors use live and archived contribution amounts with deterministic ties', () => {
  const members = [
    { id: 'a', full_name: 'A' }, { id: 'b', full_name: 'B' },
    { id: 'c', full_name: 'C' }, { id: 'd', full_name: 'D' }
  ];
  const ranked = rankTopContributors(members,
    [{ member_id: 'a', amount: '10.00' }, { member_id: 'b', amount: '8.00' }, { member_id: 'c', amount: '4.00' }],
    [{ member_id: 'c', amount: '5.00' }, { member_id: 'd', amount: '1.00' }]);
  assert.deepEqual(ranked.map(member => member.id), ['a', 'c', 'b']);
  assert.deepEqual(ranked.map(member => member.contribution_total), [1000n, 900n, 800n]);
});

test('runtime schema creates zero default and all buffer approval persistence tables idempotently', async () => {
  const statements = [];
  const pool = { async execute(sql) { statements.push(sql); return [{ affectedRows: 0 }]; } };
  await ensureBufferApprovalSchema(pool);
  const count = statements.length;
  await ensureBufferApprovalSchema(pool);
  assert.equal(statements.length, count);
  assert.match(statements[0], /ALTER TABLE `financial_settings` ALTER COLUMN `buffer_value` SET DEFAULT 0\.00/);
  assert.match(statements[1], /'pct',0\.00/);
  for (const name of ['buffer_approval_requests', 'buffer_settlement_items', 'buffer_approval_decisions', 'buffer_ledger']) {
    assert.ok(statements.some(sql => sql.includes('CREATE TABLE IF NOT EXISTS `' + name + '`')), `missing ${name}`);
  }
});
