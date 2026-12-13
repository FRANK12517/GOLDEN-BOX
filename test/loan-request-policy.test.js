const assert = require('node:assert/strict');
const test = require('node:test');
const { assertCanReviewLoanRequest, counterpartRole } = require('../api/_lib/loan-request-policy');

const request = (requester_role, requester_id = 'requester', requester_member_id = 'member-requester') => ({ requester_role, requester_id, requester_member_id });
const actor = (role, id = 'approver', member_id = role === 'member' ? 'member-approver' : null) => ({ role, id, member_id });

test('standard member requests can only be approved or rejected by leadership', () => {
  assert.equal(assertCanReviewLoanRequest(request('member'), actor('owner'), 'APPROVE'), 'LEADERSHIP');
  assert.equal(assertCanReviewLoanRequest(request('member'), actor('assistant'), 'REJECT'), 'LEADERSHIP');
  assert.throws(() => assertCanReviewLoanRequest(request('member'), actor('member'), 'APPROVE'), error => error.status === 403);
  assert.throws(() => assertCanReviewLoanRequest(request('member'), actor('admin', 'requester'), 'APPROVE'), error => error.status === 403);
});

test('administrator and assistant requests require a distinct counterpart and registered member', () => {
  assert.deepEqual(counterpartRole('admin'), ['assistant']);
  assert.deepEqual(counterpartRole('owner'), ['assistant']);
  assert.deepEqual(counterpartRole('assistant'), ['owner', 'admin']);
  assert.equal(assertCanReviewLoanRequest(request('admin'), actor('assistant'), 'APPROVE'), 'LEADERSHIP');
  assert.equal(assertCanReviewLoanRequest(request('assistant'), actor('admin'), 'APPROVE'), 'LEADERSHIP');
  assert.equal(assertCanReviewLoanRequest(request('admin'), actor('member'), 'APPROVE'), 'MEMBER');
  assert.equal(assertCanReviewLoanRequest(request('assistant'), actor('member'), 'APPROVE'), 'MEMBER');
  assert.throws(() => assertCanReviewLoanRequest(request('admin'), actor('admin'), 'APPROVE'), error => error.status === 403);
  assert.throws(() => assertCanReviewLoanRequest(request('assistant'), actor('member', 'requester', 'member-requester'), 'APPROVE'), error => error.status === 403);
  assert.throws(() => assertCanReviewLoanRequest(request('admin'), actor('member'), 'REJECT'), error => error.status === 403);
  assert.throws(() => assertCanReviewLoanRequest(request('admin'), actor('admin'), 'DECLINE'), error => error.status === 400);
});
