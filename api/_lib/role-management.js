const REASSIGN_ADMIN_ERROR = 'Only the current Administrator can reassign Administrator or Assistant Administrator roles.';

function isCurrentAdministrator(user, administratorId) {
  return Boolean(user && administratorId && user.id === administratorId && ['owner', 'admin'].includes(user.role));
}

function requireCurrentAdministrator(user, administratorId) {
  if (!isCurrentAdministrator(user, administratorId)) {
    const error = new Error(REASSIGN_ADMIN_ERROR);
    error.status = 403;
    throw error;
  }
}

function assertRoleHoldersDiffer(targetId, otherHolderId) {
  if (targetId && otherHolderId && targetId === otherHolderId) {
    const error = new Error('The same member cannot be both Administrator and Assistant Administrator.');
    error.status = 400;
    throw error;
  }
}

module.exports = { REASSIGN_ADMIN_ERROR, isCurrentAdministrator, requireCurrentAdministrator, assertRoleHoldersDiffer };
