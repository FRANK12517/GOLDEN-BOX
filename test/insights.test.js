const assert = require('node:assert/strict');
const test = require('node:test');
const { contributionBins, chartShares, buildInsights } = require('../api/_lib/insights');

test('contribution histogram covers ranges without gaps and counts members', () => {
  const bins = contributionBins([{ contributions_cents: 0 }, { contributions_cents: 49999 }, { contributions_cents: 50000 }, { contributions_cents: 199999 }, { contributions_cents: 200000 }, { contributions_cents: 1000000 }]);
  assert.deepEqual(bins.map(x => x.count), [2, 2, 1, 0, 1]);
});

test('donut shares calculate readable percentages and handle empty totals', () => {
  assert.deepEqual(chartShares([{ label: 'A', value_cents: 25000 }, { label: 'B', value_cents: 75000 }]), [{ label: 'A', value: '250.00', percentage: 25 }, { label: 'B', value: '750.00', percentage: 75 }]);
  assert.deepEqual(chartShares([{ label: 'Empty', value_cents: 0 }]), [{ label: 'Empty', value: '0.00', percentage: 0 }]);
});

function insightPool({ archived = true, hasInterest = false, repayments = [], members = [], contributions = [], tranches = [] } = {}) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      if (sql === 'SHOW COLUMNS FROM `contributions`') return [[...(archived ? [{ Field: 'archived_at' }] : [])]];
      if (sql === 'SHOW COLUMNS FROM `repayments`') return [[{ Field: 'amount' }, { Field: 'repayment_date' }, ...(hasInterest ? [{ Field: 'interest_portion' }] : [])]];
      throw new Error(`Unexpected metadata query: ${sql}`);
    },
    async execute(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes('FROM `members` AS `m`')) return [members];
      if (sql.includes('FROM `contributions`')) return [contributions];
      if (sql.includes('FROM `loan_tranches`')) return [tranches];
      if (sql.includes('FROM `repayments`')) return [repayments];
      if (sql.includes('FROM `loans`')) return [[]];
      if (sql.includes('FROM `financial_settings`')) return [[{ buffer_mode: 'pct', buffer_value: '10.00' }]];
      throw new Error(`Unexpected data query: ${sql}`);
    }
  };
}

const build = (pool, user) => buildInsights(pool, user, {
  loanPrincipalCents: async () => 0,
  calculateInterestShares: async () => ({})
});

test('insights safely handle an empty dataset and produce finite zero chart values', async () => {
  const result = await build(insightPool(), { id: 'admin', role: 'admin' });
  assert.equal(result.scope, 'group');
  assert.equal(result.summary.member_count, 0);
  assert.deepEqual(result.monthly, []);
  assert.ok(result.pie.every(item => Number.isFinite(item.percentage) && !item.value.includes('NaN')));
});

test('insights support legacy contribution and repayment schemas without optional columns', async () => {
  const pool = insightPool({ archived: false, members: [{ id: 'm1', full_name: 'Member One', contributions: '100.00' }], contributions: [{ month: '2026-01', amount: '100.00' }] });
  const result = await build(pool, { id: 'admin', role: 'admin' });
  assert.equal(result.summary.contribution_total, '100.00');
  assert.equal(result.monthly[0].contributions_cents, '100.00');
  assert.ok(pool.queries.find(q => q.sql.includes('FROM `contributions`')).sql.includes('WHERE 1=1'));
  assert.ok(pool.queries.find(q => q.sql.includes('FROM `repayments`')).sql.includes('0.00 AS `interest`'));
});

test('insights aggregate ordinary contributions and repayments into monthly chart values', async () => {
  const pool = insightPool({
    hasInterest: true,
    members: [{ id: 'm1', full_name: 'Member One', contributions: '250.00' }],
    contributions: [{ month: '2026-03', amount: '250.00' }],
    repayments: [{ member_id: 'm1', month: '2026-03', amount: '75.00', interest: '5.00' }]
  });
  const result = await build(pool, { id: 'admin', role: 'admin' });
  assert.deepEqual(result.monthly, [{ month: '2026-03', contributions_cents: '250.00', loan_disbursements_cents: '0.00', repayments_cents: '75.00', interest_cents: '5.00' }]);
  assert.equal(result.summary.buffer_reserve, '0.50');
  assert.ok(result.pie.every(item => Number.isFinite(item.percentage)));
});

test('chart aggregation clamps invalid and negative values instead of emitting NaN', () => {
  assert.deepEqual(chartShares([{ label: 'Invalid', value_cents: Number.NaN }, { label: 'Negative', value_cents: -100 }]), [
    { label: 'Invalid', value: '0.00', percentage: 0 },
    { label: 'Negative', value: '0.00', percentage: 0 }
  ]);
});

test('member insights bind all member-scoped queries to that authenticated member', async () => {
  const pool = insightPool({ members: [{ id: 'member-7', full_name: 'Own Name', contributions: '50.00' }] });
  const result = await build(pool, { id: 'user-7', member_id: 'member-7', role: 'member' });
  assert.equal(result.scope, 'member');
  assert.equal(result.summary.member_count, 1);
  const scoped = pool.queries.filter(q => q.sql.includes('WHERE `m`.`id`=?') || q.sql.includes('WHERE `member_id`=?'));
  assert.ok(scoped.length >= 3);
  assert.ok(scoped.every(q => q.params[0] === 'member-7'));
});

test('unlinked member sessions cannot request group insights', async () => {
  await assert.rejects(() => build(insightPool(), { id: 'member-user', role: 'member' }), { status: 403 });
});
