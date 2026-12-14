'use strict';

const { contributionMetadataColumns } = require('./contributions');

const cents = value => {
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) ? Math.round(numeric * 100) : 0;
};
const integerCents = value => Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
const money = value => (value / 100).toFixed(2);
const finiteCents = value => cents(value);

function contributionBins(members) {
  const ranges = [
    { label: 'GH₵0–499', max: 49999 },
    { label: 'GH₵500–1,999', min: 50000, max: 199999 },
    { label: 'GH₵2,000–4,999', min: 200000, max: 499999 },
    { label: 'GH₵5,000–9,999', min: 500000, max: 999999 },
    { label: 'GH₵10,000+', min: 1000000 }
  ];
  return ranges.map(range => ({
    ...range,
    count: members.filter(member => (range.min === undefined || member.contributions_cents >= range.min) && (range.max === undefined || member.contributions_cents <= range.max)).length
  })).map(({ min, max, ...bin }) => bin);
}

function chartShares(items) {
  const safeItems = items.map(item => ({ ...item, value_cents: Math.max(0, integerCents(item.value_cents)) }));
  const total = safeItems.reduce((sum, item) => sum + item.value_cents, 0);
  return safeItems.map(item => ({ label: item.label, value: money(item.value_cents), percentage: total ? Number((item.value_cents * 100 / total).toFixed(1)) : 0 }));
}

async function buildInsights(pool, user, { loanPrincipalCents, calculateInterestShares }) {
  const memberScoped = user.role === 'member';
  if (memberScoped && !user.member_id) throw Object.assign(new Error('A registered member account is required for member insights'), { status: 403 });
  const params = memberScoped ? [user.member_id] : [];
  const where = memberScoped ? 'WHERE `member_id`=?' : '';
  const joinsWhere = memberScoped ? 'WHERE `m`.`id`=?' : '';
  const contributionColumns = await contributionMetadataColumns(pool);
  const activeContribution = contributionColumns.has('archived_at') ? ' AND `c`.`archived_at` IS NULL' : '';
  const contributionFilter = contributionColumns.has('archived_at') ? ' AND `archived_at` IS NULL' : '';
  const [members] = await pool.execute(`SELECT \`m\`.\`id\`,\`m\`.\`full_name\`,COALESCE(SUM(\`c\`.\`amount\`),0) AS \`contributions\` FROM \`members\` AS \`m\` LEFT JOIN \`contributions\` AS \`c\` ON \`c\`.\`member_id\`=\`m\`.\`id\`${activeContribution} ${memberScoped ? 'WHERE `m`.`id`=?' : 'WHERE `m`.`is_active`=1'} GROUP BY \`m\`.\`id\`,\`m\`.\`full_name\``, params);
  const memberIds = members.map(row => row.id);
  const memberMap = Object.fromEntries(members.map(row => [row.id, { name: row.full_name, contributions_cents: cents(row.contributions) }]));
  const [contributions] = await pool.execute(`SELECT DATE_FORMAT(\`contribution_date\`,'%Y-%m') AS \`month\`,SUM(\`amount\`) AS \`amount\` FROM \`contributions\` ${where || 'WHERE 1=1'}${contributionFilter} GROUP BY DATE_FORMAT(\`contribution_date\`,'%Y-%m') ORDER BY \`month\``, params);
  const [tranches] = await pool.execute(`SELECT \`l\`.\`member_id\`,\`t\`.\`amount\`,\`t\`.\`start_date\`,DAYOFMONTH(\`t\`.\`start_date\`) AS \`start_day\` FROM \`loan_tranches\` AS \`t\` JOIN \`loans\` AS \`l\` ON \`l\`.\`id\`=\`t\`.\`loan_id\` JOIN \`members\` AS \`m\` ON \`m\`.\`id\`=\`l\`.\`member_id\` ${joinsWhere} ORDER BY \`t\`.\`start_date\``, params);
  const [repaymentColumns] = await pool.query('SHOW COLUMNS FROM `repayments`');
  const repaymentFields = new Set(repaymentColumns.map(row => row.Field));
  const interestExpression = repaymentFields.has('interest_portion') ? 'SUM(`r`.`interest_portion`)' : '0.00';
  const [repayments] = await pool.execute(`SELECT \`l\`.\`member_id\`,DATE_FORMAT(\`r\`.\`repayment_date\`,'%Y-%m') AS \`month\`,SUM(\`r\`.\`amount\`) AS \`amount\`,${interestExpression} AS \`interest\` FROM \`repayments\` AS \`r\` JOIN \`loans\` AS \`l\` ON \`l\`.\`id\`=\`r\`.\`loan_id\` JOIN \`members\` AS \`m\` ON \`m\`.\`id\`=\`l\`.\`member_id\` ${joinsWhere} GROUP BY \`l\`.\`member_id\`,DATE_FORMAT(\`r\`.\`repayment_date\`,'%Y-%m') ORDER BY \`month\``, params);
  const loanRows = memberScoped
    ? (await pool.execute('SELECT `id` FROM `loans` WHERE `member_id`=?', params))[0]
    : (await pool.execute('SELECT `id` FROM `loans`'))[0];
  const asOf = new Date().toISOString().slice(0, 10);
  let activePrincipalCents = 0;
  for (const loan of loanRows) activePrincipalCents += await loanPrincipalCents(pool, loan.id, asOf);
  const shares = await calculateInterestShares(pool);
  const sharedInterestCents = memberScoped ? finiteCents(shares[user.member_id]) : Object.values(shares).reduce((sum, value) => sum + finiteCents(value), 0);
  const contributionTotalCents = members.reduce((sum, member) => sum + cents(member.contributions), 0);
  const monthMap = new Map();
  const add = (month, key, value) => { if (!month || !/^\d{4}-\d{2}$/.test(String(month))) return; if (!monthMap.has(month)) monthMap.set(month, { month, contributions_cents: 0, loan_disbursements_cents: 0, repayments_cents: 0, interest_cents: 0 }); monthMap.get(month)[key] += finiteCents(value); };
  contributions.forEach(row => add(row.month, 'contributions_cents', row.amount));
  tranches.forEach(row => add(String(row.start_date).slice(0, 7), 'loan_disbursements_cents', row.amount));
  repayments.forEach(row => { add(row.month, 'repayments_cents', row.amount); add(row.month, 'interest_cents', row.interest); });
  const monthly = [...monthMap.values()].sort((a,b)=>a.month.localeCompare(b.month)).map(row => Object.fromEntries(Object.entries(row).map(([key,value])=>[key,key.endsWith('_cents')?money(value):value])));
  const halfMonth = tranches.filter(row => Number(row.start_day) <= 15).reduce((sum,row)=>sum+cents(row.amount),0);
  const fullMonth = tranches.filter(row => Number(row.start_day) > 15).reduce((sum,row)=>sum+cents(row.amount),0);
  const [[financial]] = await pool.execute('SELECT `buffer_mode`,`buffer_value` FROM `financial_settings` WHERE `id`=1');
  const grossInterestCents = repayments.reduce((sum,row)=>sum+cents(row.interest),0);
  const safeGrossInterestCents = Math.max(0, integerCents(grossInterestCents));
  const bufferCents = financial?.buffer_mode === 'pct' ? Math.round(safeGrossInterestCents * finiteCents(financial.buffer_value) / 10000) : Math.min(safeGrossInterestCents,finiteCents(financial?.buffer_value));
  const composition = chartShares([
    { label: 'Member contributions', value_cents: contributionTotalCents },
    { label: 'Active loan principal', value_cents: activePrincipalCents },
    { label: 'Buffer reserve', value_cents: bufferCents },
    { label: 'Shared interest', value_cents: sharedInterestCents }
  ]);
  return {
    scope: memberScoped ? 'member' : 'group',
    summary: { member_count: members.length, contribution_total: money(contributionTotalCents), active_loan_principal: money(activePrincipalCents), buffer_reserve: money(bufferCents), shared_interest: money(sharedInterestCents) },
    pie: composition,
    histogram: contributionBins(members.map(member=>({...memberMap[member.id],contributions_cents:cents(member.contributions)}))),
    monthly,
    date_tiered_loans: [{ label: 'Started 1st–15th (half-month rate)', amount: money(halfMonth), count: tranches.filter(row=>Number(row.start_day)<=15).length }, { label: 'Started 16th–end (full-month rate)', amount: money(fullMonth), count: tranches.filter(row=>Number(row.start_day)>15).length }],
    generated_at: new Date().toISOString()
  };
}

module.exports = { cents, money, contributionBins, chartShares, buildInsights };
