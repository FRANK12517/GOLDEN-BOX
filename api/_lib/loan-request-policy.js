function counterpartRole(requesterRole) {
  if (requesterRole === 'assistant') return ['owner', 'admin'];
  if (requesterRole === 'owner' || requesterRole === 'admin') return ['assistant'];
  return [];
}

function assertCanReviewLoanRequest(request, actor, decision) {
  if (!['APPROVE', 'REJECT'].includes(decision)) {
    const error = new Error('Decision must be APPROVE or REJECT'); error.status = 400; throw error;
  }
  if (actor.id === request.requester_id) {
    const error = new Error('You cannot approve or reject your own loan request'); error.status = 403; throw error;
  }
  if (request.requester_role === 'member') {
    if (!['owner', 'admin', 'assistant'].includes(actor.role)) {
      const error = new Error('Only an Administrator or Assistant Administrator can review a Member request'); error.status = 403; throw error;
    }
    return 'LEADERSHIP';
  }
  const counterpart = counterpartRole(request.requester_role);
  if (counterpart.length) {
    if (counterpart.includes(actor.role)) return 'LEADERSHIP';
    if (decision === 'APPROVE' && actor.role === 'member' && actor.member_id && actor.member_id !== request.requester_member_id) return 'MEMBER';
  }
  const error = new Error(decision === 'APPROVE'
    ? 'This request requires approval from the other Administrator role and a separate registered Member'
    : 'Only the other Administrator role can reject this leadership loan request');
  error.status = 403; throw error;
}

module.exports = { counterpartRole, assertCanReviewLoanRequest };
