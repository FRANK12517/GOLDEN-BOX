'use strict';

const METRICS = [
  ['contributions', 'Monthly Contributions'],
  ['loans_issued', 'Monthly Loans Issued'],
  ['loan_topups', 'Monthly Loan Top-Up'],
  ['loan_payments_received', 'Monthly Loan Payment Received'],
  ['loan_interest_received', 'Monthly Interest Received on Loans']
];
const ZERO = () => ({ contributions: 0n, loans_issued: 0n, loan_topups: 0n, loan_payments_received: 0n, loan_interest_received: 0n });
let schemaReady;

function periodOf(value) {
  const date = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : null;
}

function toCents(value) {
  const text = String(value ?? '0').trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) return 0n;
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  return negative ? -cents : cents;
}

function fromCents(value) {
  const amount = typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value) || 0));
  const negative = amount < 0n, absolute = negative ? -amount : amount;
  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}
const currentPeriod = (now = new Date()) => now.toISOString().slice(0, 7);
function shiftPeriod(period, delta) {
  const [year, month] = period.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}
function key(period, memberId = '') { return `${period}\u0000${memberId || ''}`; }
function add(records, period, memberId, metric, value) {
  if (!period) return;
  const id = key(period, memberId);
  if (!records.has(id)) records.set(id, { period, memberId: memberId || '', ...ZERO() });
  records.get(id)[metric] += toCents(value);
}

function ensureMonthlyFinancialSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`CREATE TABLE IF NOT EXISTS \`monthly_financial_summaries\` (
      \`period_key\` CHAR(7) NOT NULL,
      \`year_num\` SMALLINT UNSIGNED NOT NULL,
      \`month_num\` TINYINT UNSIGNED NOT NULL,
      \`scope_type\` ENUM('GROUP','MEMBER') NOT NULL,
      \`scope_id\` VARCHAR(64) NOT NULL DEFAULT '',
      \`contributions\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`loans_issued\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`loan_topups\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`loan_payments_received\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`loan_interest_received\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`buffer_context\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`net_cashflow\` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`period_key\`,\`scope_type\`,\`scope_id\`),
      KEY \`idx_monthly_financial_period\` (\`period_key\`)
    ) ENGINE=InnoDB`).then(async () => {
      await pool.query('ALTER TABLE `archive_repayments` ADD COLUMN IF NOT EXISTS `interest_portion` DECIMAL(12,2) NOT NULL DEFAULT 0.00');
      return true;
    }).catch(error => { schemaReady = null; throw error; });
  }
  return schemaReady;
}

async function collectMonthlyMetrics(pool) {
  const records = new Map();
  const [contributions] = await pool.execute('SELECT DATE_FORMAT(`contribution_date`,\'%Y-%m\') AS `period_key`,`member_id`,SUM(`amount`) AS `amount` FROM `contributions` GROUP BY DATE_FORMAT(`contribution_date`,\'%Y-%m\'),`member_id`');
  for (const row of contributions) add(records, row.period_key, row.member_id, 'contributions', row.amount);

  const [tranches] = await pool.execute('SELECT DATE_FORMAT(`t`.`start_date`,\'%Y-%m\') AS `period_key`,`l`.`member_id`,SUM(CASE WHEN `t`.`sequence_no`=1 THEN `t`.`amount` ELSE 0 END) AS `loans_issued`,SUM(CASE WHEN `t`.`sequence_no`>1 THEN `t`.`amount` ELSE 0 END) AS `loan_topups` FROM `loan_tranches` AS `t` JOIN `loans` AS `l` ON `l`.`id`=`t`.`loan_id` GROUP BY DATE_FORMAT(`t`.`start_date`,\'%Y-%m\'),`l`.`member_id`');
  for (const row of tranches) {
    add(records, row.period_key, row.member_id, 'loans_issued', row.loans_issued);
    add(records, row.period_key, row.member_id, 'loan_topups', row.loan_topups);
  }

  const [archiveTranches] = await pool.execute('SELECT DATE_FORMAT(`t`.`start_date`,\'%Y-%m\') AS `period_key`,`l`.`member_id`,SUM(CASE WHEN `t`.`sequence_no`=1 THEN `t`.`amount` ELSE 0 END) AS `loans_issued`,SUM(CASE WHEN `t`.`sequence_no`>1 THEN `t`.`amount` ELSE 0 END) AS `loan_topups` FROM `archive_loan_tranches` AS `t` JOIN `archive_loans` AS `l` ON `l`.`id`=`t`.`archive_loan_id` GROUP BY DATE_FORMAT(`t`.`start_date`,\'%Y-%m\'),`l`.`member_id`');
  for (const row of archiveTranches) {
    add(records, row.period_key, row.member_id, 'loans_issued', row.loans_issued);
    add(records, row.period_key, row.member_id, 'loan_topups', row.loan_topups);
  }

  const [repaymentColumns] = await pool.query('SHOW COLUMNS FROM `repayments`');
  const hasInterestPortion = repaymentColumns.some(column => column.Field === 'interest_portion');
  const interestExpression = hasInterestPortion ? 'SUM(`r`.`interest_portion`)' : '0.00';
  const [repayments] = await pool.execute(`SELECT DATE_FORMAT(\`r\`.\`repayment_date\`,'%Y-%m') AS \`period_key\`,\`l\`.\`member_id\`,SUM(\`r\`.\`amount\`) AS \`loan_payments_received\`,${interestExpression} AS \`loan_interest_received\` FROM \`repayments\` AS \`r\` JOIN \`loans\` AS \`l\` ON \`l\`.\`id\`=\`r\`.\`loan_id\` GROUP BY DATE_FORMAT(\`r\`.\`repayment_date\`,'%Y-%m'),\`l\`.\`member_id\``);
  for (const row of repayments) {
    add(records, row.period_key, row.member_id, 'loan_payments_received', row.loan_payments_received);
    add(records, row.period_key, row.member_id, 'loan_interest_received', row.loan_interest_received);
  }

  const [archiveRepaymentColumns] = await pool.query('SHOW COLUMNS FROM `archive_repayments`');
  const archiveInterestExpression = archiveRepaymentColumns.some(column => column.Field === 'interest_portion') ? 'SUM(`r`.`interest_portion`)' : '0.00';
  const [archiveRepayments] = await pool.execute(`SELECT DATE_FORMAT(\`r\`.\`repayment_date\`,'%Y-%m') AS \`period_key\`,\`l\`.\`member_id\`,SUM(\`r\`.\`amount\`) AS \`loan_payments_received\`,${archiveInterestExpression} AS \`loan_interest_received\` FROM \`archive_repayments\` AS \`r\` JOIN \`archive_loans\` AS \`l\` ON \`l\`.\`id\`=\`r\`.\`archive_loan_id\` GROUP BY DATE_FORMAT(\`r\`.\`repayment_date\`,'%Y-%m'),\`l\`.\`member_id\``);
  for (const row of archiveRepayments) {
    add(records, row.period_key, row.member_id, 'loan_payments_received', row.loan_payments_received);
    add(records, row.period_key, row.member_id, 'loan_interest_received', row.loan_interest_received);
  }

  const [members] = await pool.execute('SELECT `id` FROM `members` WHERE `is_active`=1');
  const period = currentPeriod();
  if (!records.has(key(period))) records.set(key(period), { period, memberId: '', ...ZERO() });
  for (const member of members) if (!records.has(key(period, member.id))) records.set(key(period, member.id), { period, memberId: member.id, ...ZERO() });
  return records;
}

async function persistRows(pool, records) {
  const [[settings]] = await pool.execute('SELECT `buffer_mode`,`buffer_value` FROM `financial_settings` WHERE `id`=1');
  const all = new Map(records);
  const groupPeriods = new Set([...records.values()].map(row => row.period));
  for (const period of groupPeriods) {
    const group = { period, memberId: '', ...ZERO() };
    for (const row of records.values()) if (row.period === period && row.memberId) for (const metric of Object.keys(group).filter(name => ['contributions','loans_issued','loan_topups','loan_payments_received','loan_interest_received'].includes(name))) group[metric] += row[metric];
    all.set(key(period), group);
  }
  const rows = [...all.values()];
  for (let offset = 0; offset < rows.length; offset += 100) {
    const batch = rows.slice(offset, offset + 100);
    const values = [];
    for (const row of batch) {
      const buffer = settings?.buffer_mode === 'pct'
        ? (row.loan_interest_received * toCents(settings.buffer_value) + 5000n) / 10000n
        : (row.loan_interest_received > toCents(settings?.buffer_value) ? toCents(settings?.buffer_value) : row.loan_interest_received);
      const net = row.contributions + row.loan_payments_received - row.loans_issued - row.loan_topups;
      values.push(row.period, Number(row.period.slice(0, 4)), Number(row.period.slice(5, 7)), row.memberId ? 'MEMBER' : 'GROUP', row.memberId, fromCents(row.contributions), fromCents(row.loans_issued), fromCents(row.loan_topups), fromCents(row.loan_payments_received), fromCents(row.loan_interest_received), fromCents(buffer), fromCents(net));
    }
    const tuples = batch.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
    await pool.execute(`INSERT INTO \`monthly_financial_summaries\`
      (\`period_key\`,\`year_num\`,\`month_num\`,\`scope_type\`,\`scope_id\`,\`contributions\`,\`loans_issued\`,\`loan_topups\`,\`loan_payments_received\`,\`loan_interest_received\`,\`buffer_context\`,\`net_cashflow\`)
      VALUES ${tuples}
      ON DUPLICATE KEY UPDATE \`contributions\`=VALUES(\`contributions\`),\`loans_issued\`=VALUES(\`loans_issued\`),\`loan_topups\`=VALUES(\`loan_topups\`),\`loan_payments_received\`=VALUES(\`loan_payments_received\`),\`loan_interest_received\`=VALUES(\`loan_interest_received\`),\`buffer_context\`=VALUES(\`buffer_context\`),\`net_cashflow\`=VALUES(\`net_cashflow\`)`, values);
  }
}

async function syncMonthlyFinancialSummaries(executor, affectedPeriods = []) {
  const records = await collectMonthlyMetrics(executor);
  for (const affected of affectedPeriods) {
    const period = String(affected.period || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) continue;
    if (!records.has(key(period))) records.set(key(period), { period, memberId: '', ...ZERO() });
    for (const memberId of affected.members || []) if (!records.has(key(period, memberId))) records.set(key(period, memberId), { period, memberId, ...ZERO() });
  }
  return persistRows(executor, records);
}

function zeroRow(period) {
  return { period_key: period, contributions: '0.00', loans_issued: '0.00', loan_topups: '0.00', loan_payments_received: '0.00', loan_interest_received: '0.00', buffer_context: '0.00', net_cashflow: '0.00' };
}

function comparison(current, previous) {
  const compared = METRICS.map(([key, label]) => {
    const currentCents = toCents(current[key]), previousCents = toCents(previous[key]), delta = currentCents - previousCents;
    return { metric: { key, label, current: current[key], previous: previous[key], difference: fromCents(delta), percent_change: previousCents === 0n ? null : Number((Number(delta) * 100 / Number(previousCents)).toFixed(1)) }, delta };
  });
  const largest = compared.reduce((best, item) => !best || (item.delta < 0n ? -item.delta : item.delta) > (best.delta < 0n ? -best.delta : best.delta) ? item : best, null);
  return { metrics: compared.map(item => item.metric), largest_change: largest && largest.delta !== 0n ? largest.metric : null };
}

async function getMonthlyDashboard(pool, user, selectedPeriod) {
  const thisPeriod = currentPeriod();
  const previousPeriod = shiftPeriod(thisPeriod, -1);
  const member = user.role === 'member';
  const scopeType = member ? 'MEMBER' : 'GROUP';
  const scopeId = member ? user.member_id : '';
  if (member && !scopeId) throw Object.assign(new Error('A registered member account is required for monthly dashboard data'), { status: 403 });
  const validSelected = selectedPeriod && /^\d{4}-(0[1-9]|1[0-2])$/.test(selectedPeriod) ? selectedPeriod : null;
  if (selectedPeriod && !validSelected) throw Object.assign(new Error('Month must use YYYY-MM format'), { status: 400 });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await syncMonthlyFinancialSummaries(conn);
    const [rows] = await conn.execute('SELECT `period_key`,`contributions`,`loans_issued`,`loan_topups`,`loan_payments_received`,`loan_interest_received`,`buffer_context`,`net_cashflow` FROM `monthly_financial_summaries` WHERE `scope_type`=? AND `scope_id`=? ORDER BY `period_key` DESC', [scopeType, scopeId]);
    await conn.commit();
    const byPeriod = new Map(rows.map(row => [row.period_key, row]));
    const current = byPeriod.get(thisPeriod) || zeroRow(thisPeriod);
    const previous = byPeriod.get(previousPeriod) || zeroRow(previousPeriod);
    const selected = validSelected ? byPeriod.get(validSelected) || zeroRow(validSelected) : current;
    return { current_period: thisPeriod, previous_period: previousPeriod, selected_period: selected.period_key, current, previous, selected, months: rows.map(row => row.period_key), history: rows, comparison: comparison(current, previous) };
  } catch (error) {
    try { await conn.rollback(); } catch {}
    throw error;
  } finally { conn.release(); }
}

module.exports = { METRICS, periodOf, toCents, fromCents, currentPeriod, shiftPeriod, comparison, ensureMonthlyFinancialSchema, collectMonthlyMetrics, persistRows, syncMonthlyFinancialSummaries, getMonthlyDashboard };
