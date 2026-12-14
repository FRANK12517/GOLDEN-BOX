const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { generateAccountNumber } = require('../api/_lib/accounts');

const databaseUrl = process.env.TIDB_TEST_DATABASE_URL;
const sessionSecret = process.env.TEST_SESSION_SECRET;
const skipReason = !databaseUrl ? 'TIDB_TEST_DATABASE_URL is not configured' : !sessionSecret || sessionSecret.length < 32 ? 'TEST_SESSION_SECRET (32+ characters) is not configured' : false;

test('loan requests remain pending until the required approvals and then synchronize into official loans', { skip: skipReason }, async t => {
  const priorUrl = process.env.DATABASE_URL, priorSecret = process.env.SESSION_SECRET;
  process.env.DATABASE_URL = databaseUrl; process.env.SESSION_SECRET = sessionSecret;
  const { db, setSession, ensureLeadershipAssignments } = require('../api/_lib/auth');
  const handler = require('../api/[...path]');
  const pool = db();
  await ensureLeadershipAssignments(pool);
  const conn = await pool.getConnection();
  const token = crypto.randomUUID(), people = {};
  let savedAssignments = [];
  const output = () => ({ statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, end(body) { this.body = body; } });
  function member(name) {
    const memberId = crypto.randomUUID(), userId = crypto.randomUUID();
    const staffId = `it-${token}-${Object.keys(people).length}`;
    const accountNumber = generateAccountNumber();
    people[name] = { memberId, userId, fullName: `${name} ${token}`, staffId, accountNumber };
  }
  for (const name of ['standard', 'admin', 'assistant', 'memberApprover', 'noLoan']) member(name);
  async function cookieFor(person) { const res = output(); await setSession(res, { id: person.userId }); return res.headers['set-cookie'].split(';', 1)[0]; }
  async function call(person, method, path, body) {
    const res = output();
    await handler({ method, url: `/api/${path}`, headers: { cookie: await cookieFor(person) }, body }, res);
    return { status: res.statusCode, body: JSON.parse(res.body || '{}') };
  }

  try {
    const [oldAssignments] = await conn.execute('SELECT `role_type`,`app_user_id` FROM `leadership_assignments`');
    savedAssignments = oldAssignments;
    for (const [key, person] of Object.entries(people)) {
      const role = key === 'admin' ? 'admin' : key === 'assistant' ? 'assistant' : 'member';
      await conn.execute('INSERT INTO `members` (`id`,`account_number`,`full_name`,`normalized_name`,`staff_id`,`phone`,`next_of_kin`,`role`) VALUES (?,?,?,?,?,?,?,?)', [person.memberId, person.accountNumber, person.fullName, person.fullName.toLowerCase(), person.staffId, '0241234567', 'Integration Contact', role]);
      await conn.execute('INSERT INTO `app_users` (`id`,`member_id`,`display_name`,`username`,`staff_id`,`password_hash`,`role`,`setup_required`,`is_active`) VALUES (?,?,?,?,?,NULL,?,0,1)', [person.userId, person.memberId, person.fullName, person.staffId.toLowerCase(), person.staffId, role]);
    }
    await conn.execute("UPDATE `leadership_assignments` SET `app_user_id`=? WHERE `role_type`='administrator'", [people.admin.userId]);
    await conn.execute("UPDATE `leadership_assignments` SET `app_user_id`=? WHERE `role_type`='assistant_administrator'", [people.assistant.userId]);

    const noLoanTopup = await call(people.noLoan, 'POST', 'loan-requests', { request_type: 'TOP_UP', loan_id: 'missing-loan', amount: '50.00', start_date: '2026-12-01' });
    assert.equal(noLoanTopup.status, 400, JSON.stringify(noLoanTopup.body));

    const standardRequest = await call(people.standard, 'POST', 'loan-requests', { request_type: 'LOAN', amount: '100.00', start_date: '2026-12-01' });
    assert.equal(standardRequest.status, 201, JSON.stringify(standardRequest.body));
    assert.equal(standardRequest.body.status, 'PENDING');
    const [beforeApproval] = await conn.execute('SELECT `id` FROM `loans` WHERE `member_id`=?', [people.standard.memberId]);
    assert.equal(beforeApproval.length, 0, 'a pending request must not create an active loan');
    const standardApproval = await call(people.admin, 'POST', `loan-requests/${standardRequest.body.id}/decision`, { decision: 'APPROVE' });
    assert.equal(standardApproval.status, 200, JSON.stringify(standardApproval.body));
    assert.equal(standardApproval.body.status, 'APPROVED');
    const officialLoanId = standardApproval.body.loan_id;
    const topupRequest = await call(people.standard, 'POST', 'loan-requests', { request_type: 'TOP_UP', loan_id: officialLoanId, amount: '25.00', start_date: '2026-12-05' });
    assert.equal(topupRequest.status, 201, JSON.stringify(topupRequest.body));
    const [tranchesBeforeTopupApproval] = await conn.execute('SELECT `id` FROM `loan_tranches` WHERE `loan_id`=?', [officialLoanId]);
    assert.equal(tranchesBeforeTopupApproval.length, 1, 'a pending top-up must not mutate an active loan');
    const topupApproval = await call(people.assistant, 'POST', `loan-requests/${topupRequest.body.id}/decision`, { decision: 'APPROVE' });
    assert.equal(topupApproval.body.status, 'APPROVED', JSON.stringify(topupApproval.body));
    const [tranches] = await conn.execute('SELECT `amount`,`start_date`,`sequence_no` FROM `loan_tranches` WHERE `loan_id`=? ORDER BY `sequence_no`', [officialLoanId]);
    assert.deepEqual(tranches.map(x => [x.amount, String(x.start_date).slice(0, 10), Number(x.sequence_no)]), [['100.00', '2026-12-01', 1], ['25.00', '2026-12-05', 2]]);

    const adminSelfRequest = await call(people.admin, 'POST', 'loan-requests', { request_type: 'LOAN', amount: '40.00', start_date: '2026-12-06' });
    assert.equal(adminSelfRequest.body.status, 'PENDING');
    const adminCounterpart = await call(people.assistant, 'POST', `loan-requests/${adminSelfRequest.body.id}/decision`, { decision: 'APPROVE' });
    assert.equal(adminCounterpart.body.status, 'PENDING');
    assert.equal(adminCounterpart.body.awaiting, 'registered Member');
    const [adminLoansBeforeSecondApproval] = await conn.execute('SELECT `id` FROM `loans` WHERE `member_id`=?', [people.admin.memberId]);
    assert.equal(adminLoansBeforeSecondApproval.length, 0, 'the leadership approver alone must not disburse an Administrator request');
    const adminMemberApproval = await call(people.memberApprover, 'POST', `loan-requests/${adminSelfRequest.body.id}/decision`, { decision: 'APPROVE' });
    assert.equal(adminMemberApproval.body.status, 'APPROVED');

    const assistantSelfRequest = await call(people.assistant, 'POST', 'loan-requests', { request_type: 'LOAN', amount: '35.00', start_date: '2026-12-07' });
    const assistantCounterpart = await call(people.admin, 'POST', `loan-requests/${assistantSelfRequest.body.id}/decision`, { decision: 'APPROVE' });
    assert.equal(assistantCounterpart.body.status, 'PENDING');
    const [assistantLoansBeforeSecondApproval] = await conn.execute('SELECT `id` FROM `loans` WHERE `member_id`=?', [people.assistant.memberId]);
    assert.equal(assistantLoansBeforeSecondApproval.length, 0, 'the leadership approver alone must not disburse an Assistant Administrator request');
    const assistantMemberApproval = await call(people.standard, 'POST', `loan-requests/${assistantSelfRequest.body.id}/decision`, { decision: 'APPROVE' });
    assert.equal(assistantMemberApproval.body.status, 'APPROVED');

    const rejectedRequest = await call(people.noLoan, 'POST', 'loan-requests', { request_type: 'LOAN', amount: '5.00', start_date: '2026-12-08' });
    const rejected = await call(people.assistant, 'POST', `loan-requests/${rejectedRequest.body.id}/decision`, { decision: 'REJECT', note: 'Integration test rejection' });
    assert.equal(rejected.body.status, 'REJECTED');

    const bootstrap = await call(people.admin, 'GET', 'bootstrap');
    assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));
    assert.ok(bootstrap.body.data.loans.some(loan => loan.id === officialLoanId));
    assert.ok(bootstrap.body.data.loanRequests.some(request => request.id === assistantSelfRequest.body.id && request.status === 'APPROVED'));
    const [requestAudit] = await conn.execute('SELECT `approval_type`,`actor_id`,`actor_role` FROM `loan_request_approvals` WHERE `request_id`=? ORDER BY `approval_type`', [adminSelfRequest.body.id]);
    assert.deepEqual(requestAudit.map(x => [x.approval_type, x.actor_id, x.actor_role]), [['LEADERSHIP', people.assistant.userId, 'assistant'], ['MEMBER', people.memberApprover.userId, 'member']]);
  } finally {
    const users = Object.values(people).map(x => x.userId), members = Object.values(people).map(x => x.memberId);
    try {
      for (const assignment of savedAssignments) await conn.execute('UPDATE `leadership_assignments` SET `app_user_id`=? WHERE `role_type`=?', [assignment.app_user_id, assignment.role_type]);
      await conn.execute('DELETE FROM `loan_request_approvals` WHERE `request_id` IN (SELECT `id` FROM `loan_requests` WHERE `requester_id` IN (?,?,?,?,?))', users);
      await conn.execute('DELETE FROM `loan_requests` WHERE `requester_id` IN (?,?,?,?,?)', users);
      await conn.execute('DELETE FROM `repayments` WHERE `loan_id` IN (SELECT `id` FROM `loans` WHERE `member_id` IN (?,?,?,?,?))', members);
      await conn.execute('DELETE FROM `loan_tranches` WHERE `loan_id` IN (SELECT `id` FROM `loans` WHERE `member_id` IN (?,?,?,?,?))', members);
      await conn.execute('DELETE FROM `loans` WHERE `member_id` IN (?,?,?,?,?)', members);
      await conn.execute('DELETE FROM `app_users` WHERE `id` IN (?,?,?,?,?)', users);
      await conn.execute('DELETE FROM `members` WHERE `id` IN (?,?,?,?,?)', members);
    } finally { conn.release(); await pool.end(); }
    if (priorUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = priorUrl;
    if (priorSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = priorSecret;
  }
});
