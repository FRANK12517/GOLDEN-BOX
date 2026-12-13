const assert = require('node:assert/strict');
const test = require('node:test');
const { isSystemOwner, requireSystemOwner, DEMO_BATCH, PEOPLE, LOANS } = require('../api/_lib/demo-data');

test('only the owner principal can pass the sample-data authorization guard', () => {
  assert.equal(isSystemOwner({ id: 'owner', role: 'owner' }), true);
  assert.equal(isSystemOwner({ id: 'owner', role: 'member' }), true, 'owner identity remains the System Owner if leadership is reassigned');
  assert.equal(isSystemOwner({ id: 'member-1', role: 'admin' }), false);
  assert.throws(() => requireSystemOwner(null), { status: 401 });
  assert.throws(() => requireSystemOwner({ id: 'member-1', role: 'admin' }), { status: 403 });
  assert.equal(requireSystemOwner({ id: 'owner' }).id, 'owner');
});

test('sample fixtures use a stable batch key and deterministic record identifiers', () => {
  assert.equal(DEMO_BATCH, 'golden-box-demo-v1');
  assert.equal(PEOPLE.length, 5);
  assert.equal(new Set(PEOPLE.map(member => member.id)).size, PEOPLE.length);
  assert.deepEqual(LOANS.map(loan => loan.id), ['demo-loan-2', 'demo-loan-4', 'demo-loan-1']);
});
