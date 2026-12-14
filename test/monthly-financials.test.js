const assert = require('node:assert/strict');
const test = require('node:test');
const { comparison, shiftPeriod, fromCents, ensureMonthlyFinancialSchema, getMonthlyDashboard } = require('../api/_lib/monthly-financials');

test('month arithmetic rolls December back to November across the year boundary', () => {
  assert.equal(shiftPeriod('2026-12', -1), '2026-11');
  assert.equal(shiftPeriod('2027-01', -1), '2026-12');
});

test('monthly currency formatting preserves integer-cent precision', () => {
  assert.equal(fromCents(9007199254740993n), '90071992547409.93');
});

test('runtime schema initialization creates the monthly summary table idempotently', async () => {
  let calls = 0;
  const pool = { query: async sql => { calls++; assert.match(sql, calls === 1 ? /CREATE TABLE IF NOT EXISTS `monthly_financial_summaries`/ : /ALTER TABLE `archive_repayments` ADD COLUMN IF NOT EXISTS `interest_portion`/); } };
  await ensureMonthlyFinancialSchema(pool);
  await ensureMonthlyFinancialSchema(pool);
  assert.equal(calls, 2);
});

test('comparison reports currency deltas, percentage changes and a zero-baseline safely', () => {
  const result = comparison(
    { contributions: '200.00', loans_issued: '0.00', loan_topups: '10.00', loan_payments_received: '80.00', loan_interest_received: '8.00' },
    { contributions: '100.00', loans_issued: '0.00', loan_topups: '0.00', loan_payments_received: '100.00', loan_interest_received: '4.00' }
  );
  assert.equal(result.metrics[0].difference, '100.00');
  assert.equal(result.metrics[0].percent_change, 100);
  assert.equal(result.metrics[1].percent_change, null);
  assert.equal(result.metrics[2].percent_change, null);
  assert.equal(result.largest_change.key, 'contributions');
  assert.equal(comparison(
    { contributions: '0.00', loans_issued: '0.00', loan_topups: '0.00', loan_payments_received: '0.00', loan_interest_received: '0.00' },
    { contributions: '0.00', loans_issued: '0.00', loan_topups: '0.00', loan_payments_received: '0.00', loan_interest_received: '0.00' }
  ).largest_change, null);
});

function monthlyPool() {
  const summaries = new Map();
  const readScopes = [];
  const insert = (period, scope, scopeId, values) => summaries.set(`${period}|${scope}|${scopeId}`, {
    period_key: period, scope_type: scope, scope_id: scopeId,
    contributions: values[0], loans_issued: values[1], loan_topups: values[2], loan_payments_received: values[3], loan_interest_received: values[4], buffer_context: values[5], net_cashflow: values[6]
  });
  insert('2020-02', 'GROUP', '', ['15.00', '0.00', '0.00', '0.00', '0.00', '0.00', '15.00']);
  insert('2026-11', 'GROUP', '', ['100.00', '0.00', '0.00', '100.00', '4.00', '0.40', '200.00']);
  const execute = async (sql, params = []) => {
    if (sql.includes('FROM `contributions`')) return [[{ period_key: '2026-12', member_id: 'member-1', amount: '200.00' }]];
    if (sql.includes('FROM `loan_tranches`')) return [[{ period_key: '2026-12', member_id: 'member-1', loans_issued: '50.00', loan_topups: '20.00' }]];
    if (sql.includes('FROM `archive_loan_tranches`')) return [[]];
    if (sql.includes('FROM `repayments`')) return [[{ period_key: '2026-12', member_id: 'member-1', loan_payments_received: '30.00', loan_interest_received: '3.00' }]];
    if (sql.includes('FROM `archive_repayments`')) return [[{ period_key: '2026-11', member_id: 'member-1', loan_payments_received: '100.00', loan_interest_received: '4.00' }]];
    if (sql.includes('FROM `members`')) return [[{ id: 'member-1' }]];
    if (sql.includes('FROM `financial_settings`')) return [[{ buffer_mode: 'pct', buffer_value: '10.00' }]];
    if (sql.startsWith('INSERT INTO `monthly_financial_summaries`')) {
      for (let offset = 0; offset < params.length; offset += 12) insert(params[offset], params[offset + 3], params[offset + 4], params.slice(offset + 5, offset + 12));
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM `monthly_financial_summaries`')) { readScopes.push(params); return [[...summaries.values()].filter(row => row.scope_type === params[0] && row.scope_id === params[1]).sort((a, b) => b.period_key.localeCompare(a.period_key))]; }
    throw new Error(`Unexpected monthly query: ${sql}`);
  };
  const conn = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {}, execute,
    query: async sql => sql === 'SHOW COLUMNS FROM `repayments`' || sql === 'SHOW COLUMNS FROM `archive_repayments`' ? [[{ Field: 'interest_portion' }]] : (() => { throw new Error(`Unexpected query: ${sql}`); })()
  };
  return { summaries, readScopes, getConnection: async () => conn };
}

test('monthly dashboard stores synchronized metrics and retains older historical months', async () => {
  const pool = monthlyPool();
  const result = await getMonthlyDashboard(pool, { role: 'admin' }, '2026-12');
  assert.equal(result.selected_period, '2026-12');
  assert.equal(result.selected.contributions, '200.00');
  assert.equal(result.selected.loans_issued, '50.00');
  assert.equal(result.selected.loan_topups, '20.00');
  assert.equal(result.selected.loan_payments_received, '30.00');
  assert.equal(result.selected.loan_interest_received, '3.00');
  assert.equal(result.previous.loan_interest_received, '4.00');
  assert.ok(result.months.includes('2020-02'));
  assert.equal(result.previous_period, '2026-11');
});

test('member dashboard queries use member scope and invalid month selectors are rejected', async () => {
  const pool = monthlyPool();
  const result = await getMonthlyDashboard(pool, { role: 'member', member_id: 'member-1' }, '2026-12');
  assert.equal(result.selected_period, '2026-12');
  assert.deepEqual(pool.readScopes.at(-1), ['MEMBER', 'member-1']);
  await assert.rejects(() => getMonthlyDashboard(monthlyPool(), { role: 'member', member_id: 'member-1' }, '2026-13'), { status: 400 });
  await assert.rejects(() => getMonthlyDashboard(monthlyPool(), { role: 'member' }), { status: 403 });
});
