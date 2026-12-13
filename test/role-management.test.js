const assert = require('node:assert/strict');
const test = require('node:test');
const { REASSIGN_ADMIN_ERROR, isCurrentAdministrator, requireCurrentAdministrator, assertRoleHoldersDiffer } = require('../api/_lib/role-management');

test('only the assigned owner or administrator can manage role assignments', () => {
  assert.equal(isCurrentAdministrator({ id: 'owner', role: 'owner' }, 'owner'), true);
  assert.equal(isCurrentAdministrator({ id: 'member-admin', role: 'admin' }, 'member-admin'), true);
  assert.equal(isCurrentAdministrator({ id: 'assistant', role: 'assistant' }, 'assistant'), false);
  assert.equal(isCurrentAdministrator({ id: 'old-admin', role: 'admin' }, 'new-admin'), false);
  assert.throws(() => requireCurrentAdministrator({ id: 'assistant', role: 'assistant' }, 'owner'), error => error.status === 403 && error.message === REASSIGN_ADMIN_ERROR);
});

test('the Administrator and Assistant Administrator must be different members', () => {
  assert.doesNotThrow(() => assertRoleHoldersDiffer('member-a', 'member-b'));
  assert.doesNotThrow(() => assertRoleHoldersDiffer('member-a', null));
  assert.throws(() => assertRoleHoldersDiffer('member-a', 'member-a'), error => error.status === 400);
});
