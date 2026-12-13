const assert = require('node:assert/strict');
const test = require('node:test');
const { ensureLoanRequestSchema } = require('../api/_lib/loan-requests');

test('runtime schema bootstrap idempotently creates request and approval tables', async () => {
  const statements = [];
  const pool = { async execute(sql) { statements.push(sql); return [{ affectedRows: 0 }]; } };
  await ensureLoanRequestSchema(pool);
  await ensureLoanRequestSchema(pool);
  assert.equal(statements.length, 2);
  assert.match(statements[0], /CREATE TABLE IF NOT EXISTS `loan_requests`/);
  assert.match(statements[0], /DECIMAL\(12,2\)/);
  assert.match(statements[1], /CREATE TABLE IF NOT EXISTS `loan_request_approvals`/);
});
