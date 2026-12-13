const assert = require('node:assert/strict');
const test = require('node:test');
const { REASSIGN_ADMIN_ERROR, isCurrentAdministrator, requireCurrentAdministrator, assertRoleHoldersDiffer } = require('../api/_lib/role-management');
const { currentRole, requireRole, requireSettingsAccess, SETTINGS_ROLES } = require('../api/_lib/auth');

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

test('Settings is editable by owner, Administrator and Assistant Administrator only', () => {
  assert.deepEqual(SETTINGS_ROLES, ['owner', 'admin', 'assistant']);
  for (const role of SETTINGS_ROLES) assert.doesNotThrow(() => requireSettingsAccess({ id: role, role }));
  assert.throws(() => requireSettingsAccess({ id: 'registered-member', role: 'member' }), error => error.status === 403);
  assert.doesNotThrow(() => requireSettingsAccess({ id: 'assistant-holder', role: 'assistant' }));
  assert.throws(() => requireCurrentAdministrator({ id: 'assistant-holder', role: 'assistant' }, 'admin-holder'), error => error.status === 403 && error.message === REASSIGN_ADMIN_ERROR);
});

test('request-time role resolution promotes current holders and immediately demotes stale sessions', async () => {
  const executor = assignments => ({ async execute(sql) { const [rows] = sql.includes('leadership_assignments') ? [[...assignments].map(([role_type, app_user_id]) => ({ role_type, app_user_id }))] : [[]]; return [rows]; } });
  assert.equal(await currentRole({ id: 'admin-new', role: 'admin' }, executor([['administrator', 'admin-new']])), 'admin');
  assert.equal(await currentRole({ id: 'assistant-new', role: 'member' }, executor([['assistant_administrator', 'assistant-new']])), 'assistant');
  assert.equal(await currentRole({ id: 'admin-old', role: 'admin' }, executor([['administrator', 'admin-new']])), 'member');
  assert.equal(await currentRole({ id: 'assistant-old', role: 'assistant' }, executor([['assistant_administrator', 'assistant-new']])), 'member');
  assert.equal(await currentRole({ id: 'owner', role: 'owner' }, executor([['administrator', 'admin-new']])), 'member');
  assert.equal(await currentRole({ id: 'owner', role: 'owner' }, executor([])), 'owner', 'owner falls back to Administrator when assignments are empty');
  assert.equal(await currentRole({ id: 'owner', role: 'owner' }, executor([['administrator', null]])), 'owner', 'owner falls back when the administrator assignment is null');
  assert.equal(await currentRole({ id: 'owner', role: 'member' }, executor([['assistant_administrator', 'assistant-new']])), 'owner', 'owner fallback also works when only the assistant row exists');
  assert.equal(await currentRole({ id: 'owner', role: 'owner' }, executor([['administrator', 'owner']])), 'owner');
  const promotedAdmin = await currentRole({ id: 'admin-new', role: 'member' }, executor([['administrator', 'admin-new']]));
  const promotedAssistant = await currentRole({ id: 'assistant-new', role: 'member' }, executor([['assistant_administrator', 'assistant-new']]));
  assert.doesNotThrow(() => requireRole({ id: 'admin-new', role: promotedAdmin }, ['owner', 'admin', 'assistant']));
  assert.doesNotThrow(() => requireRole({ id: 'assistant-new', role: promotedAssistant }, ['owner', 'admin', 'assistant']));
  for (const oldRole of [
    await currentRole({ id: 'admin-old', role: 'admin' }, executor([['administrator', 'admin-new']])),
    await currentRole({ id: 'assistant-old', role: 'assistant' }, executor([['assistant_administrator', 'assistant-new']]))
  ]) assert.throws(() => requireRole({ id: 'old-user', role: oldRole }, ['owner', 'admin', 'assistant']), error => error.status === 403);
});
