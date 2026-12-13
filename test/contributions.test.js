const assert = require('node:assert/strict');
const test = require('node:test');
const { contributionPaymentFields } = require('../api/_lib/contributions');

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
