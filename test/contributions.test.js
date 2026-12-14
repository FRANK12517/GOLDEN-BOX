const assert = require('node:assert/strict');
const test = require('node:test');
const { contributionPaymentFields, hasContributionMetadata, contributionSelectFields } = require('../api/_lib/contributions');
const handler = require('../api/[...path]');

test('cash contributions discard all mobile money fields', () => {
  assert.deepEqual(contributionPaymentFields({ contribution_mode: 'CASH', momo_network: 'MTN', momo_phone: '0241234567', momo_transaction_id: 'old-ref' }), {
    contribution_mode: 'CASH', momo_network: null, momo_phone: null, momo_transaction_id: null
  });
});

test('mobile money contributions normalize MTN and Telecel details', () => {
  assert.deepEqual(contributionPaymentFields({ contribution_mode: 'MOBILE_MONEY', momo_network: 'mtn', momo_phone: '024 123 4567', momo_transaction_id: 'MM-001' }), {
    contribution_mode: 'MOBILE_MONEY', momo_network: 'MTN', momo_phone: '0241234567', momo_transaction_id: 'MM-001'
  });
  assert.equal(contributionPaymentFields({ contribution_mode: 'MOBILE_MONEY', momo_network: 'TELECEL', momo_phone: '+233 24 123 4567', momo_transaction_id: 'MM-002' }).momo_network, 'TELECEL');
});

test('mobile money validation rejects missing or malformed required fields', () => {
  for (const fields of [
    { contribution_mode: 'BANK' },
    { contribution_mode: 'MOBILE_MONEY', momo_network: 'MTN', momo_phone: '0241234567' },
    { contribution_mode: 'MOBILE_MONEY', momo_network: 'OTHER', momo_phone: '0241234567', momo_transaction_id: 'MM-003' },
    { contribution_mode: 'MOBILE_MONEY', momo_network: 'MTN', momo_phone: '1234', momo_transaction_id: 'MM-004' }
  ]) assert.throws(() => contributionPaymentFields(fields), error => error.status === 400);
});

test('legacy contribution schemas project cash and null Mobile Money fields for bootstrap', () => {
  const legacyColumns = new Set(['id', 'member_id', 'amount', 'contribution_date', 'note', 'is_demo']);
  assert.equal(hasContributionMetadata(legacyColumns), false);
  assert.equal(contributionSelectFields(legacyColumns), "'CASH' AS `mode`,NULL AS `momo_network`,NULL AS `momo_phone`,NULL AS `momo_transaction_id`");
});

test('bootstrap snapshot reads legacy schemas as cash instead of failing', async () => {
  const queries = [];
  const pool = { async query(sql) {
    queries.push(sql);
    if (sql.startsWith('SHOW COLUMNS FROM `contributions`')) return [[{ Field: 'id' }, { Field: 'member_id' }, { Field: 'amount' }, { Field: 'contribution_date' }, { Field: 'note' }, { Field: 'is_demo' }], []];
    if (sql.includes('FROM contributions AS c JOIN members AS m')) return [[{ id: 'legacy-1', mid: 'member-1', amt: '10.00', date: '2026-01-01', note: '', demo: 0, mode: 'CASH', momo_network: null, momo_phone: null, momo_transaction_id: null }], []];
    return [[], []];
  } };
  const snapshot = await handler.snapshot(pool);
  assert.deepEqual(snapshot.contribs, [{ id: 'legacy-1', mid: 'member-1', amt: '10.00', date: '2026-01-01', note: '', demo: 0, mode: 'CASH', momo_network: null, momo_phone: null, momo_transaction_id: null }]);
  assert.equal(snapshot.about.ver, `Version ${require('../package.json').version.split('.')[0]}.0 (Web Edition)`);
  assert.equal(snapshot.dev.name, 'FRANKIT CONSULT');
  assert.equal(snapshot.dev.title, 'We provide reliable IT and financial solutions for groups and organisations. From systems and support to financial tools and strategy, we help organisations run efficiently, make better decisions, and build for long-term success.');
  assert.equal(snapshot.dev.org, 'Frank Abban');
  assert.equal(snapshot.dev.phone, '0241911273');
  assert.equal(snapshot.dev.phone2, '0207530771');
  assert.equal(snapshot.dev.ack.split('\n').length, 7);
  assert.equal(snapshot.about.feat.split('\n').length, 11);
  assert.ok(queries.every(sql => !sql.includes('contribution_mode,momo_network')));
});
