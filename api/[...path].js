const crypto = require('node:crypto');
const APP_VERSION = require('../package.json').version;
const APP_VERSION_LABEL = `Version ${APP_VERSION.split('.')[0]}.0 (Web Edition)`;
const APP_INFO = Object.freeze({
  name: 'Golden Box',
  description: 'Golden Box helps groups manage member savings and contributions, track loans and repayments, share interest fairly, calculate member take-home amounts, maintain a correction audit trail, and prepare reports and statements.',
  features: [
    'Unlimited member capacity with no fixed roster cap',
    'Member registration with full name, staff ID, phone number, and next of kin',
    'Contributions with notes, search, and a running total per member',
    'Unified loan top-ups where each portion keeps its own start date and rate schedule under one loan',
    'Date-tiered interest: half-month rate for loans taken 1st–15th and full-month rate after, both adjustable in Settings',
    'Automatic repayment allocation split into interest first, then principal',
    'Monthly break points with the buffer deducted before interest is shared',
    'Proportional interest distribution based on each member’s contributions',
    'Built-in insights with analytics, suggestions, and forecasts generated from the group’s records',
    'Customization and security controls including themes, PIN lock, January reset (off by default), demo data, and backup',
    'Instant live updates across every screen as soon as an entry is saved'
  ],
  developerName: 'FRANKIT CONSULT',
  developerTitle: 'We provide reliable IT and financial solutions for groups and organisations. From systems and support to financial tools and strategy, we help organisations run efficiently, make better decisions, and build for long-term success.',
  developerOrganization: 'Frank Abban',
  developerPhone: '0241911273',
  developerPhone2: '0207530771',
  acknowledgements: [
    'Almighty God, for the grace, strength and wisdom that guided this work',
    'Dr. Gabriel Annan, Lecturer, University of Cape Coast, for his mentorship and commitment to excellence',
    'Rev. Ebenezer Asibu Dadzie, for spiritual guidance, encouragement and prayer through difficult moments',
    'Nana Stephen Acquah, Headteacher of Dunkwa-Abontsen D/A Basic School, for his words of encouragement, acceptance, and support in the face of rejection—God bless you, Nana',
    'Mama Ernestina Hagan of Ekumfi Essuehyia, for her exceptional motherly love, care, kindness, support and compassion shown to my family since I came to the community (God bless you, Mama Ernestina)',
    'The members and colleagues who tested the app and encouraged its development',
    'My wife and children, for their patience and steady support'
  ],
  motto: '"I can do all things through Christ which strengtheneth me." Philippians 4:13'
});
const { db, setSession, clearSession, currentUser, currentRole, ensureLeadershipAssignments, ensureSessionSchema, touchSessionActivity, invalidateSession, IDLE_TIMEOUT_MINUTES, IDLE_WARNING_MINUTES, requireRole, requireSettingsAccess, hashPassword, verifyPassword, assertSessionConfig } = require('./_lib/auth');
const { contributionPaymentFields, contributionMetadataColumns, hasContributionMetadata, contributionSelectFields } = require('./_lib/contributions');
const { isCurrentAdministrator, requireCurrentAdministrator, assertRoleHoldersDiffer } = require('./_lib/role-management');
const { ensureLoanRequestSchema } = require('./_lib/loan-requests');
const { assertCanReviewLoanRequest } = require('./_lib/loan-request-policy');
const { validateDraft, validateDraftView, validateSaveReason } = require('./_lib/session-state');
const { ensureDemoDataSchema, requireSystemOwner, loadDemoData, resetDemoData } = require('./_lib/demo-data');
const { ACCOUNT_PATTERN, lockAccountAllocator, allocateUniqueAccountNumber, ensureAccountNumberSchema } = require('./_lib/accounts');
const { buildInsights } = require('./_lib/insights');
const { ensureMonthlyFinancialSchema, syncMonthlyFinancialSummaries, getMonthlyDashboard } = require('./_lib/monthly-financials');
const { ensureBufferApprovalSchema } = require('./_lib/buffer-approvals');
const { cents: bufferCents, money: bufferMoney, bufferByMonth, validateSettlementEntries, rankTopContributors } = require('./_lib/buffer-approval');
const WRITERS = ['owner', 'admin', 'assistant'];
const ALL_ROLES = ['owner', 'admin', 'assistant', 'member'];
const json = (res, status, value) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(value)); };
const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const id = () => crypto.randomUUID();
const moneyCents = v => Math.round(Number(v || 0) * 100);
const interestCents = (balance, ratePct) => Number((BigInt(balance) * BigInt(moneyCents(ratePct)) + 5000n) / 10000n);
const norm = s => String(s || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
const roleCheck = (u, roles = WRITERS) => requireRole(u, roles);
function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body || '{}'); } catch { throw fail(400, 'Invalid JSON'); } }
  return new Promise((resolve, reject) => { let raw = ''; req.on('data', c => { raw += c; if (raw.length > 1e6) reject(fail(413, 'Request too large')); }); req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { reject(fail(400, 'Invalid JSON')); } }); req.on('error', reject); });
}
function amount(v, name = 'amount') {
  const s = String(v ?? '');
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(s) || Number(s) <= 0) throw fail(400, `${name} must be a positive amount with at most two decimal places`);
  return Number(s).toFixed(2);
}
function legacyAmount(v) { const n=Number(v);if(!Number.isFinite(n)||n<=0||n>9999999999.99)throw fail(400,'Imported amounts must be positive and fit DECIMAL(12,2)');return (Math.round((n+Number.EPSILON)*100)/100).toFixed(2); }
function date(v, name = 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0,10)!==v) throw fail(400, `${name} must be YYYY-MM-DD`); return v; }
function intId(v) { if (!String(v || '').trim() || String(v).length > 64) throw fail(400, 'Invalid record id'); return String(v); }
function decodePathSegments(value, decode=true) {
  const parts=(Array.isArray(value)?value:[value]).flatMap(x=>String(x||'').split('/')).filter(Boolean);
  if(parts[0]==='api')parts.shift();
  if(!decode)return parts;
  try{return parts.map(decodeURIComponent)}catch{throw fail(400,'Malformed API path')}
}
function normalizeApiPath(pathname) {
  let path=String(pathname||'').replace(/\\/g,'/').replace(/\/{2,}/g,'/').replace(/^\/+|\/+$/g,'');
  if(path==='api')return '';
  if(path.startsWith('api/'))path=path.slice(4);
  return path;
}
function routeSegments(req) {
  if(req.apiPath!==undefined)return decodePathSegments(req.apiPath,false);
  const parsed=new URL(req.url||'/', 'https://vercel.invalid'),pathname=parsed.pathname;
  const normalized=normalizeApiPath(pathname);
  const placeholder=/(?:^|\/)\[\.\.\.path\](?:\.js)?$/i.test(normalized);
  const queryPath=parsed.searchParams.getAll('path');
  const catchallParam=(req.query&&req.query.path)??(queryPath.length>1?queryPath:queryPath[0]);
  if(placeholder||(normalized===''&&catchallParam))return decodePathSegments(catchallParam,false);
  return decodePathSegments(normalized);
}
async function setting(key) { const [r] = await db().execute('SELECT setting_value FROM app_settings WHERE setting_key=?', [key]); return r[0] ? r[0].setting_value : null; }
function parseSetting(value) { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { return value; } }
const ADMINISTRATOR_SETTING = 'administrator_user_id';
const ASSISTANT_ADMINISTRATOR_SETTING = 'assistant_administrator_user_id';
async function roleAssignments(executor, lock = false, changedBy = null) {
  let tableAvailable = true, stored;
  try { const [rows] = await executor.execute(`SELECT \`role_type\`,\`app_user_id\` FROM \`leadership_assignments\`${lock ? ' FOR UPDATE' : ''}`); stored = new Map(rows.map(row => [row.role_type, row.app_user_id])); }
  catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    tableAvailable = false;
    const [rows] = await executor.execute(`SELECT \`setting_key\`,\`setting_value\` FROM \`app_settings\` WHERE \`setting_key\` IN (?,?)${lock ? ' FOR UPDATE' : ''}`, [ADMINISTRATOR_SETTING, ASSISTANT_ADMINISTRATOR_SETTING]);
    stored = new Map(rows.map(row => [row.setting_key, parseSetting(row.setting_value)]));
  }
  const infer = async (roleType, settingKey) => {
    const lookupKey = tableAvailable ? roleType : settingKey;
    if (stored.has(lookupKey)) return stored.get(lookupKey) || null;
    if (settingKey === ADMINISTRATOR_SETTING) {
      const [owners] = await executor.execute("SELECT `id` FROM `app_users` WHERE `id`='owner' AND `is_active`=1 LIMIT 1");
      if (owners.length) return owners[0].id;
    }
    const rawRole = roleType === 'assistant_administrator' ? 'assistant' : 'admin';
    const [users] = await executor.execute('SELECT u.`id` FROM `app_users` AS u JOIN `members` AS m ON m.`id`=u.`member_id` WHERE u.`role`=? AND u.`is_active`=1 AND m.`is_active`=1 ORDER BY u.`created_at`,u.`id` LIMIT 1', [rawRole]);
    return users[0]?.id || null;
  };
  let administratorId = await infer('administrator', ADMINISTRATOR_SETTING);
  let assistantAdministratorId = await infer('assistant_administrator', ASSISTANT_ADMINISTRATOR_SETTING);
  if (lock && tableAvailable) {
    await executor.execute("INSERT IGNORE INTO `leadership_assignments` (`role_type`,`app_user_id`) VALUES ('administrator',?),('assistant_administrator',?)", [administratorId, assistantAdministratorId]);
    const [locked] = await executor.execute("SELECT `role_type`,`app_user_id` FROM `leadership_assignments` WHERE `role_type` IN ('administrator','assistant_administrator') FOR UPDATE");
    const values = new Map(locked.map(row => [row.role_type, row.app_user_id]));
    administratorId = values.get('administrator') || null;
    assistantAdministratorId = values.get('assistant_administrator') || null;
  }
  if (lock && !tableAvailable) for (const [key, value] of [[ADMINISTRATOR_SETTING, administratorId], [ASSISTANT_ADMINISTRATOR_SETTING, assistantAdministratorId]]) await executor.execute('INSERT IGNORE INTO `app_settings` (`setting_key`,`setting_value`,`updated_by_user_id`) VALUES (?,?,?)', [key, JSON.stringify(value), changedBy]);
  const holder = async userId => {
    if (!userId) return null;
    const [users] = await executor.execute('SELECT u.`id`,u.`display_name`,u.`role`,u.`member_id`,u.`staff_id` AS `user_staff_id`,m.`full_name`,m.`staff_id`,m.`account_number` FROM `app_users` AS u LEFT JOIN `members` AS m ON m.`id`=u.`member_id` WHERE u.`id`=? AND u.`is_active`=1 AND (u.`member_id` IS NULL OR m.`is_active`=1) LIMIT 1', [userId]);
    const u = users[0];
    return u ? { id: u.id, name: u.full_name || u.display_name, role: u.role, member_id: u.member_id, staff_id: u.staff_id || u.user_staff_id || null, account_number: u.account_number || null } : null;
  };
  return { administrator: await holder(administratorId), assistantAdministrator: await holder(assistantAdministratorId), tableAvailable };
}
function roleAssignmentPayload(assignments) {
  const publicHolder = holder => holder && ({ id: holder.id, member_id: holder.member_id, name: holder.name, staff_id: holder.staff_id, account_number: holder.account_number });
  return { canManage: true, administrator: publicHolder(assignments.administrator), assistantAdministrator: publicHolder(assignments.assistantAdministrator) };
}
async function snapshot(p = db()) {
  const [members] = await p.query("SELECT id,account_number AS acct,full_name AS name,staff_id AS staff,next_of_kin AS kin,phone,role,is_demo AS demo FROM members WHERE is_active=1 ORDER BY full_name");
  const contributionColumns = await contributionMetadataColumns(p);
  const activeContributionFilter = contributionColumns.has('archived_at') ? 'WHERE `archived_at` IS NULL ' : '';
  const [contribs] = await p.query(`SELECT c.id,c.member_id AS \`mid\`,m.account_number AS \`account_number\`,c.amount AS \`amt\`,c.contribution_date AS \`date\`,c.note,c.is_demo AS \`demo\`,${contributionSelectFields(contributionColumns,'c')} FROM contributions AS c JOIN members AS m ON m.id=c.member_id ${activeContributionFilter ? 'WHERE c.`archived_at` IS NULL ' : ''}ORDER BY c.contribution_date`);
  const [correctionTables] = await p.query("SHOW TABLES LIKE 'contribution_corrections'");
  const [corrections] = correctionTables.length ? await p.query('SELECT id,contribution_id,previous_values,corrected_values,error_description,correction_type,correction_note,actor_role,actor_name,actor_id,created_at FROM contribution_corrections ORDER BY created_at DESC LIMIT 500') : [[]];
  const [loans] = await p.query("SELECT l.id,l.member_id AS mid,m.account_number AS account_number,l.is_demo AS demo FROM loans AS l JOIN members AS m ON m.id=l.member_id ORDER BY l.created_at");
  const [loanRequests] = await p.query(`SELECT \`lr\`.*,
    \`m\`.\`full_name\` AS \`requester_name\`,\`m\`.\`staff_id\` AS \`requester_staff_id\`,\`m\`.\`account_number\` AS \`requester_account_number\`,
    \`au\`.\`display_name\` AS \`leadership_approver_name\`,\`mu\`.\`display_name\` AS \`member_approver_name\`,\`ru\`.\`display_name\` AS \`rejector_name\`
    FROM \`loan_requests\` AS \`lr\`
    JOIN \`members\` AS \`m\` ON \`m\`.\`id\`=\`lr\`.\`requester_member_id\`
    LEFT JOIN \`app_users\` AS \`au\` ON \`au\`.\`id\`=\`lr\`.\`admin_or_assistant_approved_by\`
    LEFT JOIN \`app_users\` AS \`mu\` ON \`mu\`.\`id\`=\`lr\`.\`member_approved_by\`
    LEFT JOIN \`app_users\` AS \`ru\` ON \`ru\`.\`id\`=\`lr\`.\`rejected_by\`
    ORDER BY \`lr\`.\`created_at\` DESC`);
  const [loanRequestApprovals] = await p.query('SELECT `request_id`,`approval_type`,`decision`,`actor_id`,`actor_role`,`actor_name`,`note`,`created_at` FROM `loan_request_approvals` ORDER BY `created_at`,`id`');
  const [tranches] = await p.query("SELECT id,loan_id,amount AS amt,start_date AS date,is_demo AS demo FROM loan_tranches ORDER BY sequence_no");
  const [repayments] = await p.query("SELECT id,loan_id,amount AS amt,repayment_date AS date,is_demo AS demo FROM repayments ORDER BY repayment_date");
  const [settings] = await p.query('SELECT setting_key,setting_value FROM app_settings');
  const [[financial]] = await p.query('SELECT half_month_rate_pct,full_month_rate_pct,buffer_mode,buffer_value,january_reset_enabled FROM financial_settings WHERE id=1');
  const [archives] = await p.query('SELECT id,label,closed_at AS at,closed_by_name AS `by` FROM year_archives ORDER BY closed_at');
  const [ac] = await p.query('SELECT * FROM archive_contributions ORDER BY contribution_date');
  const [al] = await p.query('SELECT * FROM archive_loans');
  const [at] = await p.query('SELECT * FROM archive_loan_tranches ORDER BY sequence_no');
  const [ar] = await p.query('SELECT * FROM archive_repayments ORDER BY repayment_date');
  const [shares] = await p.query('SELECT * FROM archive_interest_shares');
  const [deleted] = await p.query("SELECT id AS tid,record_type,original_record_id,loan_id,member_id,record_snapshot,description AS `desc`,deleted_by_name AS `by`,deleted_by_role AS role,deleted_at AS at,restored_at AS rat,restored_by_name AS rby FROM deleted_records ORDER BY deleted_at DESC");
  const cfg = Object.fromEntries(settings.map(x => [x.setting_key, parseSetting(x.setting_value)]));
  return {
    members, contribs, loans: loans.map(l => ({ ...l, acct:l.account_number, tranches: tranches.filter(t => t.loan_id === l.id).map(t=>({...t,account_number:l.account_number})), pays: repayments.filter(r => r.loan_id === l.id).map(r=>({...r,account_number:l.account_number})) })),
    loanRequests: loanRequests.map(r => ({...r, approvals: loanRequestApprovals.filter(a => a.request_id === r.id)})),
    cfg: { half: Number(financial?.half_month_rate_pct ?? 1), full: Number(financial?.full_month_rate_pct ?? 2.5), bt: financial?.buffer_mode ?? 'pct', buf: Number(financial?.buffer_value ?? 0), jan: !!financial?.january_reset_enabled, theme: cfg.theme ?? 'system', pin: '' },
    about: { br: 'fk', name: APP_INFO.name, ver: APP_VERSION_LABEL, desc: APP_INFO.description, feat: APP_INFO.features.join('\n') },
    dev: { name: APP_INFO.developerName, title: APP_INFO.developerTitle, org: APP_INFO.developerOrganization, phone: APP_INFO.developerPhone, phone2: APP_INFO.developerPhone2, link: '', ack: APP_INFO.acknowledgements.join('\n'), motto: APP_INFO.motto },
    archive: archives.map(a => ({ id: a.id, label: a.label, at: a.at, by: a.by,
      contribs: ac.filter(x => x.archive_id === a.id).map(x => ({ id: x.id, mid: x.member_id, amt: x.amount, date: x.contribution_date, note: x.note, mode: x.contribution_mode || 'CASH', momo_network: x.momo_network, momo_phone: x.momo_phone, momo_transaction_id: x.momo_transaction_id })),
      loans: al.filter(x => x.archive_id === a.id).map(x => ({ id: x.id, mid: x.member_id, tranches: at.filter(t => t.archive_loan_id === x.id).map(t => ({ id: t.id, amt: t.amount, date: t.start_date })), pays: ar.filter(t => t.archive_loan_id === x.id).map(t => ({ id: t.id, amt: t.amount, date: t.repayment_date })) })),
      share: Object.fromEntries(shares.filter(s => s.archive_id === a.id).map(s => [s.member_id, Number(s.amount)])) })),
    trash: deleted.map(t => ({ ...t, rec: parseSetting(t.record_snapshot) })), corrections: corrections.map(x => ({...x,previous_values:parseSetting(x.previous_values),corrected_values:parseSetting(x.corrected_values)}))
  };
}
async function bufferMetrics(executor) {
  const [[settings]] = await executor.execute('SELECT `buffer_mode`,`buffer_value` FROM `financial_settings` WHERE `id`=1');
  const [periods] = await executor.execute('SELECT DATE_FORMAT(`repayment_date`,\'%Y-%m\') AS `month`,SUM(`interest_portion`) AS `gross_interest` FROM `repayments` WHERE `interest_portion`>0 GROUP BY DATE_FORMAT(`repayment_date`,\'%Y-%m\') ORDER BY `month`');
  const [[applied]] = await executor.execute('SELECT COALESCE(SUM(`amount`),0) AS `amount` FROM `buffer_ledger`');
  const calculation = bufferByMonth(periods, settings?.buffer_mode || 'pct', String(settings?.buffer_value ?? '0.00'));
  const appliedCents = bufferCents(String(applied?.amount || '0.00'));
  const availableCents = calculation.calculated_cents > appliedCents ? calculation.calculated_cents - appliedCents : 0n;
  return {
    mode: settings?.buffer_mode || 'pct', value: String(settings?.buffer_value ?? '0.00'),
    calculation_base: bufferMoney(calculation.base_cents), calculated_buffer: bufferMoney(calculation.calculated_cents),
    already_applied: bufferMoney(appliedCents), available_buffer: bufferMoney(availableCents),
    periods: calculation.periods
  };
}
async function bufferWorkflow(executor) {
  const metrics = await bufferMetrics(executor);
  const [[request]] = await executor.execute('SELECT `id`,`requested_by_user_id`,`requested_by_role`,`requested_by_name`,`buffer_mode`,`buffer_value`,`calculation_base`,`buffer_amount`,`status`,`created_at`,`approved_at`,`applied_at`,`rejected_at` FROM `buffer_approval_requests` ORDER BY `created_at` DESC,`id` DESC LIMIT 1');
  if (!request) return { metrics, latest: null };
  const [settlement] = await executor.execute('SELECT `recipient_member_id`,`recipient_name`,`account_number`,`amount` FROM `buffer_settlement_items` WHERE `request_id`=? ORDER BY `created_at`,`id`', [request.id]);
  const [approvers] = await executor.execute('SELECT `rank_num`,`approver_member_id`,`approver_user_id`,`approver_name`,`contribution_total`,`decision`,`decision_at` FROM `buffer_approval_decisions` WHERE `request_id`=? ORDER BY `rank_num`', [request.id]);
  return { metrics, latest: { ...request, settlement, approvers, approved_count: approvers.filter(x => x.decision === 'APPROVED').length, pending_count: approvers.filter(x => x.decision === 'PENDING').length } };
}
async function topBufferContributors(executor) {
  const [columns] = await executor.execute('SHOW COLUMNS FROM `contributions`');
  const hasArchiveColumn = columns.some(column => column.Field === 'archived_at');
  const [members] = await executor.execute('SELECT `id`,`full_name` FROM `members` WHERE `is_active`=1');
  const [live] = await executor.execute(`SELECT \`member_id\`,SUM(\`amount\`) AS \`amount\` FROM \`contributions\` ${hasArchiveColumn ? 'WHERE `archived_at` IS NULL ' : ''}GROUP BY \`member_id\``);
  const [archived] = await executor.execute('SELECT `member_id`,SUM(`amount`) AS `amount` FROM `archive_contributions` GROUP BY `member_id`');
  const ranked = rankTopContributors(members, live, archived, 3).filter(row => row.contribution_total > 0n);
  if (ranked.length < 3) throw fail(409, 'Buffer approval requires three active registered contributors with positive contributions');
  const ids = ranked.map(row => row.id), placeholders = ids.map(() => '?').join(',');
  const [users] = await executor.execute(`SELECT \`id\`,\`member_id\`,\`is_active\` FROM \`app_users\` WHERE \`member_id\` IN (${placeholders}) AND \`is_active\`=1`, ids);
  const usersByMember = new Map(users.map(row => [row.member_id, row]));
  const result = ranked.map(row => ({ ...row, user: usersByMember.get(row.id) }));
  if (result.some(row => !row.user)) throw fail(409, 'Each of the three highest contributors must have an active sign-in account before requesting buffer approval');
  return result;
}
function contributionMigrationRequired() { return fail(503, 'Database update required: apply schema.sql to enable Mobile Money contributions', 'SCHEMA_MIGRATION_REQUIRED'); }
async function insertContributionRow(executor, record, ignore = false, columns) {
  const available = columns || await contributionMetadataColumns(executor);
  const verb = ignore ? 'INSERT IGNORE' : 'INSERT';
  if (!hasContributionMetadata(available)) {
    if (record.payment.contribution_mode !== 'CASH') throw contributionMigrationRequired();
    const result = await executor.execute(`${verb} INTO contributions(id,member_id,amount,contribution_date,note,is_demo,created_by_user_id) VALUES(?,?,?,?,?,?,?)`, [record.id,record.member_id,record.amount,record.date,record.note,record.is_demo,record.created_by_user_id]);
    await guardContributionRecord(executor, record.id); return result;
  }
  const result = await executor.execute(`${verb} INTO contributions(id,member_id,amount,contribution_date,note,is_demo,created_by_user_id,contribution_mode,momo_network,momo_phone,momo_transaction_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [record.id,record.member_id,record.amount,record.date,record.note,record.is_demo,record.created_by_user_id,record.payment.contribution_mode,record.payment.momo_network,record.payment.momo_phone,record.payment.momo_transaction_id]);
  await guardContributionRecord(executor, record.id); return result;
}
async function guardContributionRecord(executor, contributionId) {
  const [tables] = await executor.query("SHOW TABLES LIKE 'contribution_record_guards'");
  if (tables.length) await executor.execute('INSERT IGNORE INTO contribution_record_guards(contribution_id) VALUES(?)', [contributionId]);
}
async function insertArchivedContributionRow(executor, record, ignore = false, columns) {
  const available = columns || await contributionMetadataColumns(executor, 'archive_contributions');
  const verb = ignore ? 'INSERT IGNORE' : 'INSERT';
  if (!hasContributionMetadata(available)) {
    if (record.payment.contribution_mode !== 'CASH') throw contributionMigrationRequired();
    return executor.execute(`${verb} INTO archive_contributions(id,archive_id,original_contribution_id,member_id,amount,contribution_date,note) VALUES(?,?,?,?,?,?,?)`, [record.id,record.archive_id,record.original_contribution_id,record.member_id,record.amount,record.date,record.note]);
  }
  return executor.execute(`${verb} INTO archive_contributions(id,archive_id,original_contribution_id,member_id,amount,contribution_date,note,contribution_mode,momo_network,momo_phone,momo_transaction_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [record.id,record.archive_id,record.original_contribution_id,record.member_id,record.amount,record.date,record.note,record.payment.contribution_mode,record.payment.momo_network,record.payment.momo_phone,record.payment.momo_transaction_id]);
}
async function createMember(payload, actor) {
  const name = String(payload.name || '').trim().replace(/\s+/g, ' '), staff = String(payload.staff_id || payload.staff || '').trim();
  const phone = String(payload.phone || '').trim(), kin = String(payload.next_of_kin || payload.kin || '').trim();
  if (!name || name.length > 160 || !staff || staff.length > 100 || !phone || phone.length > 40 || !kin || kin.length > 160) throw fail(400, 'Name, staff ID, phone, and next of kin are required');
  if (payload.role && payload.role !== 'member') throw fail(403, 'Register the person as a member first, then use Settings role reassignment.');
  const role = 'member';
  const conn = await db().getConnection();
  try {
    await conn.beginTransaction();
    await lockAccountAllocator(conn);
    const [dupe] = await conn.execute('SELECT id FROM members WHERE staff_id=? OR normalized_name=? LIMIT 1 FOR UPDATE', [staff, norm(name)]);
    if (dupe.length) throw fail(409, 'A member with that staff ID or name already exists', 'member_exists');
    let account = await allocateUniqueAccountNumber(conn);
    const memberId = id(), userId = id();
    for (let attempt=0; ; attempt++) {
      try { await conn.execute('INSERT INTO members(id,account_number,full_name,normalized_name,staff_id,phone,next_of_kin,role) VALUES(?,?,?,?,?,?,?,?)', [memberId, account, name, norm(name), staff, phone, kin, role]); break; }
      catch (error) {
        if (error.code !== 'ER_DUP_ENTRY' || attempt >= 7) throw error;
        const [staffCollision] = await conn.execute('SELECT `id` FROM `members` WHERE `staff_id`=? OR `normalized_name`=? LIMIT 1', [staff, norm(name)]);
        if (staffCollision.length) throw error;
        account = await allocateUniqueAccountNumber(conn);
      }
    }
    await conn.execute('INSERT INTO app_users(id,member_id,display_name,username,password_hash,role,setup_required,is_active) VALUES(?,?,?,?,NULL,?,1,1)', [userId, memberId, name, staff.toLowerCase(), role]);
    await conn.commit();
    return { id: memberId, name, staff_id: staff, phone, next_of_kin: kin, account_number: account, role };
  } catch (e) { await conn.rollback(); if (e.code === 'ER_DUP_ENTRY') throw fail(409, 'That staff ID or account number is already registered', 'member_exists'); throw e; }
  finally { conn.release(); }
}
function canAccessMember(user, memberId) { if (user.role !== 'member') return; if (user.member_id !== memberId) throw fail(403, 'Members may access only their own records'); }
async function memberIdFromPayload(executor, payload) {
  const suppliedId = payload.member_id ?? payload.mid;
  if (payload.account_number !== undefined && payload.account_number !== null && String(payload.account_number).trim() !== '') {
    const accountNumber = String(payload.account_number).trim();
    if (!ACCOUNT_PATTERN.test(accountNumber)) throw fail(400, 'Account number must use the format 22011020 followed by five digits');
    const [rows] = await executor.execute('SELECT `id` FROM `members` WHERE `account_number`=? AND `is_active`=1 LIMIT 1', [accountNumber]);
    if (!rows.length) throw fail(404, 'Account number not found');
    if (suppliedId !== undefined && String(suppliedId) !== String(rows[0].id)) throw fail(400, 'Member ID and account number do not match');
    return rows[0].id;
  }
  return intId(suppliedId);
}
async function addDeleted(type, recordId, loanId, memberId, record, user, conn) {
  await conn.execute(`INSERT INTO deleted_records(id,record_type,original_record_id,loan_id,member_id,record_snapshot,description,deleted_by_user_id,deleted_by_name,deleted_by_role) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [id(), type, recordId, loanId || null, memberId, JSON.stringify(record), `${type}: ${record.amount} on ${record.date}`, user.id, user.name || 'Administrator', user.role]);
}
async function archiveRestore(t, user, conn) {
  const r = t.record_snapshot;
  if (t.record_type === 'contribution') { const payment = contributionPaymentFields(r); await insertContributionRow(conn,{id:t.original_record_id,member_id:t.member_id,amount:r.amount,date:r.contribution_date,note:r.note||'',is_demo:r.is_demo||0,created_by_user_id:user.id,payment}); }
  else if (t.record_type === 'loan_tranche') await conn.execute('INSERT INTO loan_tranches(id,loan_id,amount,start_date,sequence_no,is_demo,created_by_user_id) VALUES(?,?,?,?,?,?,?)', [t.original_record_id,t.loan_id,r.amount,r.start_date,r.sequence_no||1,r.is_demo||0,user.id]);
  else {const allocation=await repaymentPreview(conn,t.loan_id,String(r.repayment_date).slice(0,10),r.amount);await conn.execute('INSERT INTO repayments(id,loan_id,amount,repayment_date,interest_portion,principal_portion,balance_after,is_demo,created_by_user_id) VALUES(?,?,?,?,?,?,?,?,?)', [t.original_record_id,t.loan_id,r.amount,r.repayment_date,allocation.interest_portion,allocation.principal_portion,allocation.balance_after,r.is_demo||0,user.id]);}
  await conn.execute('UPDATE deleted_records SET restored_at=CURRENT_TIMESTAMP,restored_by_user_id=?,restored_by_name=? WHERE id=?', [user.id,user.name,t.id]);
}
async function loanPrincipalCents(conn, loanId, asOf) {
  const [tranches]=await conn.execute('SELECT amount,start_date FROM loan_tranches WHERE loan_id=? ORDER BY sequence_no',[loanId]);
  const [payments]=await conn.execute('SELECT amount,repayment_date FROM repayments WHERE loan_id=?',[loanId]);
  const [[rates]]=await conn.execute('SELECT half_month_rate_pct,full_month_rate_pct FROM financial_settings WHERE id=1');
  const bal=tranches.map(t=>moneyCents(t.amount)),events=[];
  for(let i=0;i<tranches.length;i++){
    const start=String(tranches[i].start_date),[year0,month0,day]=start.split('-').map(Number);let year=year0,month=month0;
    if(day<=15&&start<=asOf)events.push({date:start,type:0,index:i,rate:Number(rates.half_month_rate_pct)});
    for(;;){month++;if(month>12){month=1;year++;}const d=`${year}-${String(month).padStart(2,'0')}-01`;if(d>asOf)break;events.push({date:d,type:0,index:i,rate:Number(rates.full_month_rate_pct)});}
  }
  for(const p of payments){const d=String(p.repayment_date);if(d<=asOf)events.push({date:d,type:1,payment:moneyCents(p.amount)});}
  events.sort((a,b)=>a.date.localeCompare(b.date)||a.type-b.type);let interest=0;
  const total=()=>bal.reduce((s,x)=>s+x,0);
  for(const e of events){if(e.type===0){interest+=interestCents(bal[e.index],e.rate);}else{let paid=Math.min(e.payment,interest);interest-=paid;let principal=Math.min(e.payment-paid,total());for(let i=0;i<bal.length&&principal>0;i++){const take=Math.min(principal,bal[i]);bal[i]-=take;principal-=take;}}}
  return total();
}
async function repaymentPreview(conn, loanId, asOf, amountValue) {
  const [tranches]=await conn.execute('SELECT amount,start_date FROM loan_tranches WHERE loan_id=? ORDER BY sequence_no',[loanId]);
  const [payments]=await conn.execute('SELECT amount,repayment_date FROM repayments WHERE loan_id=? AND repayment_date<=? ORDER BY repayment_date,created_at',[loanId,asOf]);
  const [[rates]]=await conn.execute('SELECT half_month_rate_pct,full_month_rate_pct FROM financial_settings WHERE id=1');
  const bal=tranches.map(t=>moneyCents(t.amount)),events=[];
  for(let i=0;i<tranches.length;i++){const start=String(tranches[i].start_date),[y0,m0,day]=start.split('-').map(Number);let y=y0,m=m0;if(day<=15&&start<=asOf)events.push({date:start,type:0,index:i,rate:Number(rates.half_month_rate_pct)});for(;;){m++;if(m>12){m=1;y++;}const d=`${y}-${String(m).padStart(2,'0')}-01`;if(d>asOf)break;events.push({date:d,type:0,index:i,rate:Number(rates.full_month_rate_pct)});}}
  for(const p of payments)events.push({date:String(p.repayment_date),type:1,amount:moneyCents(p.amount)});
  events.sort((a,b)=>a.date.localeCompare(b.date)||a.type-b.type);let interest=0;
  const total=()=>bal.reduce((s,x)=>s+x,0);
  for(const e of events){if(e.type===0)interest+=interestCents(bal[e.index],e.rate);else{if(e.amount>interest+total())throw fail(409,'Existing repayments exceed the calculated loan balance');const ip=Math.min(e.amount,interest);interest-=ip;let pp=Math.min(e.amount-ip,total());for(let i=0;i<bal.length&&pp>0;i++){const n=Math.min(pp,bal[i]);bal[i]-=n;pp-=n;}}}
  const cents=amountValue==null?0:moneyCents(amountValue);if(cents>interest+total())throw fail(400,'Repayment exceeds interest due and outstanding principal');const interestPortion=Math.min(cents,interest),principalPortion=Math.min(cents-interestPortion,total());return {interest_portion:(interestPortion/100).toFixed(2),principal_portion:(principalPortion/100).toFixed(2),balance_after:((total()-principalPortion)/100).toFixed(2)};
}
async function calculateInterestShares(conn) {
  const [members]=await conn.query('SELECT id FROM members WHERE is_active=1');
  const contribColumns=await contributionMetadataColumns(conn);const [contribs]=await conn.query(`SELECT member_id,amount,contribution_date FROM contributions ${contribColumns.has('archived_at')?'WHERE `archived_at` IS NULL ':''}ORDER BY contribution_date`);
  const [repays]=await conn.query('SELECT r.repayment_date,r.interest_portion FROM repayments r ORDER BY r.repayment_date');
  const [[cfg]]=await conn.query('SELECT buffer_mode,buffer_value FROM financial_settings WHERE id=1');
  const totals=Object.fromEntries(members.map(m=>[m.id,0]));
  const months=[...new Set(repays.filter(r=>moneyCents(r.interest_portion)>0).map(r=>String(r.repayment_date).slice(0,7)))].sort();
  for(const month of months){const end=`${month}-31`,gross=repays.filter(r=>String(r.repayment_date).slice(0,7)===month).reduce((s,r)=>s+BigInt(moneyCents(r.interest_portion)),0n);if(!gross)continue;const buffer=cfg.buffer_mode==='pct'?(gross*BigInt(moneyCents(cfg.buffer_value))+5000n)/10000n:BigInt(moneyCents(cfg.buffer_value)),net=gross>buffer?gross-buffer:0n;
    const weights=Object.fromEntries(members.map(m=>[m.id,0n]));for(const x of contribs)if(String(x.contribution_date)<=end&&weights[x.member_id]!==undefined)weights[x.member_id]+=BigInt(moneyCents(x.amount));const sum=Object.values(weights).reduce((a,b)=>a+b,0n);if(!sum||!net)continue;
    let assigned=0n;const ranked=members.map(m=>{const n=net*weights[m.id],base=n/sum;assigned+=base;return{id:m.id,base,rem:n%sum}}).sort((a,b)=>a.rem===b.rem?0:a.rem>b.rem?-1:1);const pennies=Number(net-assigned);for(let i=0;i<ranked.length;i++)totals[ranked[i].id]+=Number(ranked[i].base)+(i<pennies?1:0);
  }
  return Object.fromEntries(Object.entries(totals).map(([mid,c])=>[mid,(c/100).toFixed(2)]));
}
async function recalculateLoanRepayments(conn, loanId) {
  const [tranches]=await conn.execute('SELECT id,amount,start_date FROM loan_tranches WHERE loan_id=? ORDER BY sequence_no',[loanId]);
  const [payments]=await conn.execute('SELECT id,amount,repayment_date,created_at FROM repayments WHERE loan_id=? ORDER BY repayment_date,created_at,id',[loanId]);
  const [[rates]]=await conn.execute('SELECT half_month_rate_pct,full_month_rate_pct FROM financial_settings WHERE id=1');
  const balances=tranches.map(t=>moneyCents(t.amount)),events=[];
  for(let i=0;i<tranches.length;i++){const start=String(tranches[i].start_date).slice(0,10),[y0,m0,day]=start.split('-').map(Number);let y=y0,m=m0;if(day<=15)events.push({date:start,type:0,index:i,rate:Number(rates.half_month_rate_pct)});for(;;){m++;if(m>12){m=1;y++;}const d=`${y}-${String(m).padStart(2,'0')}-01`;if(d>String(payments.at(-1)?.repayment_date||start).slice(0,10))break;events.push({date:d,type:0,index:i,rate:Number(rates.full_month_rate_pct)});}}
  for(const p of payments)events.push({date:String(p.repayment_date).slice(0,10),type:1,p});events.sort((a,b)=>a.date.localeCompare(b.date)||a.type-b.type||String(a.p?.id||'').localeCompare(String(b.p?.id||'')));
  let interest=0;const total=()=>balances.reduce((s,x)=>s+x,0);
  for(const e of events){if(e.type===0){interest+=interestCents(balances[e.index],e.rate);continue;}const amt=moneyCents(e.p.amount);if(amt>interest+total())throw fail(409,'Repayment exceeds interest due and outstanding principal');const ip=Math.min(amt,interest);interest-=ip;let pp=Math.min(amt-ip,total());const principalPaid=pp;for(let i=0;i<balances.length&&pp>0;i++){const n=Math.min(pp,balances[i]);balances[i]-=n;pp-=n;}await conn.execute('UPDATE repayments SET interest_portion=?,principal_portion=?,balance_after=? WHERE id=?',[(ip/100).toFixed(2),(principalPaid/100).toFixed(2),(total()/100).toFixed(2),e.p.id]);}
}
async function createLoanRequest(req, res, user) {
  roleCheck(user, ALL_ROLES);
  if (!user.member_id) throw fail(403, 'Loan requests are available to registered members only');
  const b = await body(req), requestType = String(b.request_type || b.type || 'LOAN').toUpperCase();
  if (!['LOAN', 'TOP_UP'].includes(requestType)) throw fail(400, 'Request type must be LOAN or TOP_UP');
  const requestedAmount = amount(b.amount), startDate = date(b.start_date || b.date || new Date().toISOString().slice(0, 10));
  const note = String(b.note || '').trim();
  if (note.length > 500) throw fail(400, 'Request note must be 500 characters or fewer');
  const targetLoanId = requestType === 'TOP_UP' ? intId(b.loan_id || b.target_loan_id) : null;
  if (requestType === 'LOAN' && (b.loan_id || b.target_loan_id)) throw fail(400, 'A new loan request cannot include an existing loan');
  const conn = await db().getConnection(), requestId = id();
  try {
    await conn.beginTransaction();
    const [members] = await conn.execute('SELECT `id` FROM `members` WHERE `id`=? AND `is_active`=1 FOR UPDATE', [user.member_id]);
    if (!members.length) throw fail(403, 'Only active registered members can request a loan');
    if (requestType === 'TOP_UP') {
      const [loans] = await conn.execute('SELECT `id`,`member_id` FROM `loans` WHERE `id`=? FOR UPDATE', [targetLoanId]);
      if (!loans.length || loans[0].member_id !== user.member_id) throw fail(400, 'Top-Up Request requires your own active eligible loan');
      if (await loanPrincipalCents(conn, targetLoanId, startDate) <= 0) throw fail(400, 'Top-Up Request requires an active loan with outstanding principal');
    }
    await conn.execute('INSERT INTO `loan_requests` (`id`,`requester_id`,`requester_member_id`,`requester_role`,`request_type`,`target_loan_id`,`amount`,`requested_start_date`,`request_note`,`status`) VALUES (?,?,?,?,?,?,?,?,?,\'PENDING\')',
      [requestId, user.id, user.member_id, user.role, requestType, targetLoanId, requestedAmount, startDate, note]);
    await conn.commit();
    return json(res, 201, { id: requestId, requester_member_id: user.member_id, requester_account_number: user.account_number || null, request_type: requestType, amount: requestedAmount, requested_start_date: startDate, status: 'PENDING' });
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}
async function decideLoanRequest(req, res, user, requestId) {
  roleCheck(user, ALL_ROLES);
  const b = await body(req), decision = String(b.decision || '').toUpperCase(), note = String(b.note || '').trim();
  if (!['APPROVE', 'REJECT'].includes(decision)) throw fail(400, 'Decision must be APPROVE or REJECT');
  if (note.length > 500 || decision === 'REJECT' && !note) throw fail(400, 'A rejection note of 1 to 500 characters is required when rejecting');
  const conn = await db().getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute('SELECT * FROM `loan_requests` WHERE `id`=? FOR UPDATE', [requestId]);
    if (!rows.length) throw fail(404, 'Loan request not found');
    const request = rows[0];
    if (request.status !== 'PENDING') throw fail(409, `This request is already ${String(request.status).toLowerCase()}`);
    const approvalType = assertCanReviewLoanRequest(request, user, decision);
    const approvalExists = approvalType === 'LEADERSHIP' ? request.admin_or_assistant_approved_by : request.member_approved_by;
    if (approvalExists && approvalExists !== user.id) throw fail(409, 'Another approver has already recorded this approval');

    if (decision === 'REJECT') {
      await conn.execute('UPDATE `loan_requests` SET `status`=\'REJECTED\',`rejected_by`=?,`rejected_role`=?,`rejection_note`=?,`rejected_at`=CURRENT_TIMESTAMP WHERE `id`=?', [user.id, user.role, note, requestId]);
      await conn.execute('INSERT INTO `loan_request_approvals` (`id`,`request_id`,`approval_type`,`decision`,`actor_id`,`actor_role`,`actor_name`,`note`) VALUES (?,?,\'REJECTION\',\'REJECTED\',?,?,?,?)', [id(), requestId, user.id, user.role, user.name, note]);
      await conn.commit();
      return json(res, 200, { id: requestId, status: 'REJECTED' });
    }

    if (!approvalExists) {
      if (approvalType === 'LEADERSHIP') {
        await conn.execute('UPDATE `loan_requests` SET `admin_or_assistant_approved_by`=?,`admin_or_assistant_approver_role`=?,`admin_or_assistant_approved_at`=CURRENT_TIMESTAMP WHERE `id`=?', [user.id, user.role, requestId]);
      } else {
        await conn.execute('UPDATE `loan_requests` SET `member_approved_by`=?,`member_approver_role`=\'member\',`member_approved_at`=CURRENT_TIMESTAMP WHERE `id`=?', [user.id, requestId]);
      }
      await conn.execute('INSERT INTO `loan_request_approvals` (`id`,`request_id`,`approval_type`,`decision`,`actor_id`,`actor_role`,`actor_name`,`note`) VALUES (?,?,?,\'APPROVED\',?,?,?,?)', [id(), requestId, approvalType, user.id, user.role, user.name, note]);
      if (approvalType === 'LEADERSHIP') request.admin_or_assistant_approved_by = user.id;
      else request.member_approved_by = user.id;
    }

    const requiresDualApproval = request.requester_role !== 'member';
    const fullyApproved = !requiresDualApproval || (request.admin_or_assistant_approved_by && request.member_approved_by);
    if (!fullyApproved) {
      await conn.commit();
      return json(res, 200, { id: requestId, status: 'PENDING', awaiting: request.member_approved_by ? 'Administrator or Assistant Administrator' : 'registered Member' });
    }

    const memberId = request.requester_member_id, startDate = String(request.requested_start_date).slice(0, 10), requestAmount = String(request.amount);
    let officialLoanId = request.target_loan_id;
    if (request.request_type === 'LOAN') {
      officialLoanId = id();
      await conn.execute('INSERT INTO `loans` (`id`,`member_id`,`is_demo`,`created_by_user_id`) VALUES (?,?,0,?)', [officialLoanId, memberId, user.id]);
      await conn.execute('INSERT INTO `loan_tranches` (`id`,`loan_id`,`amount`,`start_date`,`sequence_no`,`is_demo`,`created_by_user_id`) VALUES (?,?,?,?,1,0,?)', [id(), officialLoanId, requestAmount, startDate, user.id]);
    } else {
      const [loanRows] = await conn.execute('SELECT `id`,`member_id` FROM `loans` WHERE `id`=? FOR UPDATE', [request.target_loan_id]);
      if (!loanRows.length || loanRows[0].member_id !== memberId || await loanPrincipalCents(conn, request.target_loan_id, startDate) <= 0) throw fail(409, 'The requested top-up loan is no longer active or eligible');
      officialLoanId = loanRows[0].id;
      const [[sequence]] = await conn.execute('SELECT COALESCE(MAX(`sequence_no`),0)+1 AS `next_sequence` FROM `loan_tranches` WHERE `loan_id`=? FOR UPDATE', [officialLoanId]);
      await conn.execute('INSERT INTO `loan_tranches` (`id`,`loan_id`,`amount`,`start_date`,`sequence_no`,`is_demo`,`created_by_user_id`) VALUES (?,?,?,?,?,0,?)', [id(), officialLoanId, requestAmount, startDate, sequence.next_sequence, user.id]);
    }
    await recalculateLoanRepayments(conn, officialLoanId);
    await conn.execute('UPDATE `loan_requests` SET `status`=\'APPROVED\',`loan_id`=?,`approved_at`=CURRENT_TIMESTAMP WHERE `id`=?', [officialLoanId, requestId]);
    await syncMonthlyFinancialSummaries(conn);
    await conn.commit();
    return json(res, 200, { id: requestId, status: 'APPROVED', loan_id: officialLoanId, request_type: request.request_type });
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}
module.exports = async (req, res) => {
  try {
    const route = routeSegments(req);
    const method = req.method.toUpperCase();
    if (route[0] === 'health' && method === 'GET') { await db().query('SELECT 1'); await ensureAccountNumberSchema(db()); await ensureLeadershipAssignments(); await ensureLoanRequestSchema(db()); await ensureSessionSchema(db()); await ensureDemoDataSchema(db()); await ensureMonthlyFinancialSchema(db()); await ensureBufferApprovalSchema(db()); return json(res, 200, { ok: true, database: 'golden_box', version: APP_VERSION, app_version: APP_VERSION_LABEL }); }
    await ensureAccountNumberSchema(db());
    await ensureLeadershipAssignments();
    await ensureLoanRequestSchema(db());
    await ensureSessionSchema(db());
    await ensureDemoDataSchema(db());
    await ensureMonthlyFinancialSchema(db());
    await ensureBufferApprovalSchema(db());
    const user = await currentUser(req);
    if (route[0] === 'auth' && route[1] === 'setup-owner' && method === 'POST') {
      assertSessionConfig();
      const b = await body(req), password = String(b.password || '');
      if (password.length < 12 || password.length > 200) throw fail(400, 'Owner password must be at least 12 characters');
      const conn = await db().getConnection();
      try { await conn.beginTransaction(); const [r] = await conn.execute("SELECT id,display_name,role FROM app_users WHERE id='owner' AND username='owner' AND staff_id='867615' AND role='owner' AND is_active=1 AND setup_required=1 AND password_hash IS NULL FOR UPDATE"); if (!r.length) throw fail(409, 'Owner setup is unavailable or has already been completed. Sign in with the configured owner password.');
        const hash = hashPassword(password); await conn.execute("UPDATE app_users SET password_hash=?,setup_required=0 WHERE id='owner' AND setup_required=1", [hash]); await conn.commit(); const owner={id:'owner',name:r[0].display_name,role:'owner',member_id:null}; await setSession(res,owner); return json(res,201,{user:owner});
      } catch(e){await conn.rollback();throw e} finally{conn.release()}
    }
    if (route[0] === 'auth' && route[1] === 'login' && method === 'POST') {
      assertSessionConfig();
      const b=await body(req), username=String(b.staff_id||b.username||'').trim(), password=String(b.password||''); if(username.length>191||password.length>200||String(b.name||'').length>160)throw fail(400,'Sign-in values are too long');let u;
      const [owners]=await db().execute("SELECT id,display_name,staff_id,role,password_hash,setup_required FROM app_users WHERE id='owner' AND is_active=1");
      const owner=owners[0];
      const ownerAttempt = owner && (username.toLowerCase()==='owner' || (username===owner.staff_id && norm(b.name)===norm(owner.display_name)));
      if (ownerAttempt) {
        if (Number(owner.setup_required) || !owner.password_hash) throw fail(428,'Complete owner setup first');
        if (!verifyPassword(password,owner.password_hash)) throw fail(401,'Invalid sign-in details');
        u={id:owner.id,name:owner.display_name,role:await currentRole({id:owner.id,role:owner.role}),member_id:null,staff_id:owner.staff_id};
      } else if (username && b.name) {
        const [rows]=await db().execute("SELECT u.id,u.display_name,u.role,u.member_id,m.full_name,m.staff_id,m.account_number FROM app_users u JOIN members m ON m.id=u.member_id WHERE m.staff_id=? AND m.normalized_name=? AND u.role<>'owner' AND m.is_active=1 AND u.is_active=1 LIMIT 1",[username,norm(b.name)]);
        if(rows[0])u={id:rows[0].id,name:rows[0].full_name,role:rows[0].role,member_id:rows[0].member_id,staff_id:rows[0].staff_id,account_number:rows[0].account_number};
      }
      if (!u) throw fail(401,'Invalid sign-in details');
      await setSession(res,u); return json(res,200,{user:u});
    }
    if (route[0] === 'auth' && route[1] === 'logout' && method === 'POST') { let reason='user_logout';try{const b=await body(req);if(b.reason==='idle_timeout')reason='idle_timeout'}catch{} await invalidateSession(req,reason);clearSession(res); return json(res,200,{ok:true,reason}); }
    if (route[0] === 'auth' && route[1] === 'me' && method === 'GET') { if(!user)throw fail(401,'Sign in required'); return json(res,200,{user,session:{idle_warning_minutes:IDLE_WARNING_MINUTES,idle_timeout_minutes:IDLE_TIMEOUT_MINUTES}}); }
    if (route[0] === 'auth' && route[1] === 'check-pin' && method === 'POST') { roleCheck(user);const b=await body(req),pin=String(b.pin||'');if(pin.length>128)throw fail(400,'PIN is too long');const stored=parseSetting(await setting('session_pin_hash'));if(!stored)return json(res,200,{ok:true,configured:false,valid:false});return json(res,200,{ok:true,configured:true,valid:verifyPassword(pin,stored)}); }
    if (!user) throw fail(401,'Sign in required');

    if (route[0] === 'demo' && route[1] === 'load' && method === 'POST') { requireSystemOwner(user); const result=await loadDemoData(user,{db,contributionMetadataColumns,hasContributionMetadata,repaymentPreview,recalculateLoanRepayments});await syncMonthlyFinancialSummaries(db());return json(res,200,{ok:true,...result}); }
    if (route[0] === 'demo' && route[1] === 'reset' && method === 'POST') { requireSystemOwner(user); const result=await resetDemoData(user,{db,recalculateLoanRepayments});await syncMonthlyFinancialSummaries(db());return json(res,200,{ok:true,...result}); }

    if (route[0] === 'session' && route[1] === 'config' && method === 'GET') return json(res,200,{idle_warning_minutes:IDLE_WARNING_MINUTES,idle_timeout_minutes:IDLE_TIMEOUT_MINUTES});
    if (route[0] === 'session' && route[1] === 'activity' && method === 'POST') { if(!await touchSessionActivity(req,user))throw fail(401,'Session expired due to inactivity'); return json(res,200,{ok:true,expires_in_seconds:IDLE_TIMEOUT_MINUTES*60}); }
    if (route[0] === 'session' && route[1] === 'autosave' && method === 'GET') { const [rows]=await db().execute('SELECT `active_view`,`draft_state`,`save_reason`,`saved_at` FROM `session_autosaves` WHERE `user_id`=? LIMIT 1',[user.id]);const row=rows[0];if(!row)return json(res,200,{draft:null});let draftState=row.draft_state;if(typeof draftState==='string'){try{draftState=JSON.parse(draftState)}catch{draftState={fields:[],scrollY:0}}}return json(res,200,{draft:{active_view:row.active_view,draft_state:draftState,save_reason:row.save_reason,saved_at:row.saved_at}}); }
    if (route[0] === 'session' && route[1] === 'autosave' && method === 'POST') { const b=await body(req),view=validateDraftView(b.active_view),draft=validateDraft(b.draft_state),reason=validateSaveReason(b.reason);await db().execute('INSERT INTO `session_autosaves` (`user_id`,`member_id`,`active_view`,`draft_state`,`save_reason`) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE `member_id`=VALUES(`member_id`),`active_view`=VALUES(`active_view`),`draft_state`=VALUES(`draft_state`),`save_reason`=VALUES(`save_reason`),`saved_at`=CURRENT_TIMESTAMP',[user.id,user.member_id||null,view,JSON.stringify(draft),reason]);return json(res,200,{ok:true,saved_at:new Date().toISOString()}); }
    if (route[0] === 'session' && route[1] === 'autosave' && method === 'DELETE') { await db().execute('DELETE FROM `session_autosaves` WHERE `user_id`=?',[user.id]);return json(res,200,{ok:true}); }

    if (route[0] === 'insights' && method === 'GET') {
      roleCheck(user, ALL_ROLES);
      try {
        return json(res, 200, await buildInsights(db(), user, { loanPrincipalCents, calculateInterestShares }));
      } catch (error) {
        console.error('Pictorial analysis aggregation failed', {
          code: error.code || 'INSIGHTS_AGGREGATION_ERROR',
          message: error.message,
          role: user.role,
          memberScoped: user.role === 'member'
        });
        throw error;
      }
    }

    if (route[0] === 'contributions' && method === 'DELETE') return json(res,403,{error:'Contribution records cannot be deleted; use Make corrections instead.'});

    if (route[0] === 'dashboard' && route[1] === 'monthly' && method === 'GET') {
      roleCheck(user, ALL_ROLES);
      let period = req.query?.month;
      if (period === undefined) period = new URL(req.url || '/', 'http://localhost').searchParams.get('month') || undefined;
      return json(res, 200, await getMonthlyDashboard(db(), user, period));
    }
    if (route[0] === 'bootstrap' && method === 'GET') { roleCheck(user,ALL_ROLES); const data=await snapshot(),assignments=await roleAssignments(db());data.monthlySummary=await getMonthlyDashboard(db(),user);data.bufferWorkflow=await bufferWorkflow(db());if(user.role==='member')delete data.bufferWorkflow.metrics;data.members.forEach(member=>{member.role=member.id===assignments.administrator?.member_id?'admin':member.id===assignments.assistantAdministrator?.member_id?'assistant':'member'});if(user.role==='member'){data.members=data.members.filter(x=>x.id===user.member_id);data.contribs=data.contribs.filter(x=>x.mid===user.member_id);data.loans=data.loans.filter(x=>x.mid===user.member_id);data.loanRequests=data.loanRequests.filter(x=>x.requester_member_id===user.member_id||(x.status==='PENDING'&&x.requester_role!=='member'&&x.requester_member_id!==user.member_id));data.archive=data.archive.map(a=>({...a,contribs:a.contribs.filter(x=>x.mid===user.member_id),loans:a.loans.filter(x=>x.mid===user.member_id),share:Object.fromEntries(Object.entries(a.share).filter(([mid])=>mid===user.member_id))}));data.trash=[];data.corrections=[];}else if(!WRITERS.includes(user.role)){data.trash=[];data.corrections=[];}data.roleAssignments=isCurrentAdministrator(user,assignments.administrator?.id)?roleAssignmentPayload(assignments):null; return json(res,200,{user,data}); }
    if (route[0] === 'members' && route.length === 1 && method === 'POST') { roleCheck(user); const result=await createMember(await body(req),user); return json(res,201,result); }
    if (route[0] === 'members' && route[1] === 'by-staff' && route[2] && method === 'GET') { roleCheck(user,ALL_ROLES);if(user.role==='member'&&user.staff_id!==route[2])throw fail(403,'Members may look up only their own record');const [r]=await db().execute('SELECT id,full_name AS name,staff_id,phone,next_of_kin,account_number,role FROM members WHERE staff_id=? AND is_active=1 LIMIT 1',[route[2]]); return r[0]?json(res,200,r[0]):json(res,404,{error:'Member not found'}); }
    if (route[0] === 'members' && route[1] === 'by-account' && route[2] && method === 'GET') {
      roleCheck(user, ALL_ROLES);
      const accountNumber = String(route[2]).trim();
      if (!ACCOUNT_PATTERN.test(accountNumber)) throw fail(400, 'Account number must use the format 22011020 followed by five digits');
      const [rows] = await db().execute('SELECT `id`,`account_number`,`full_name`,`staff_id`,`phone`,`next_of_kin`,`role` FROM `members` WHERE `account_number`=? AND `is_active`=1 LIMIT 1', [accountNumber]);
      if (!rows.length) throw fail(404, 'Account number not found');
      const member = rows[0]; canAccessMember(user, member.id);
      const data = await snapshot(), memberLoans = data.loans.filter(x => x.mid === member.id), contributions = data.contribs.filter(x => x.mid === member.id);
      const archives = data.archive.map(a => ({...a,contribs:a.contribs.filter(x=>x.mid===member.id),loans:a.loans.filter(x=>x.mid===member.id),share:a.share[member.id]||'0.00'}));
      const interestShares = await calculateInterestShares(db());
      const currentContributionTotal = contributions.reduce((sum,x)=>sum+moneyCents(x.amt),0);
      const archivedContributions = archives.flatMap(a=>a.contribs);
      const contributionTotal = currentContributionTotal + archivedContributions.reduce((sum,x)=>sum+moneyCents(x.amt),0);
      const repaymentTotal = memberLoans.reduce((sum,l)=>sum+(l.pays||[]).reduce((s,x)=>s+moneyCents(x.amt),0),0);
      const archivedRepaymentTotal = archives.flatMap(a=>a.loans).reduce((sum,l)=>sum+(l.pays||[]).reduce((s,x)=>s+moneyCents(x.amt),0),0);
      const allTimeInterestShare = moneyCents(interestShares[member.id]||0) + archives.reduce((sum,a)=>sum+moneyCents(a.share),0);
      const asOf=new Date().toISOString().slice(0,10);let outstandingPrincipal=0;for(const loan of memberLoans)outstandingPrincipal+=await loanPrincipalCents(db(),loan.id,asOf);
      const ledger = [
        ...contributions.map(x=>({type:'contribution',id:x.id,date:x.date,amount:x.amt,mode:x.contribution_mode||'CASH',momo_network:x.momo_network||null,momo_phone:x.momo_phone||null,momo_transaction_id:x.momo_transaction_id||null,note:x.note})),
        ...memberLoans.flatMap(l=>[(l.tranches||[]).map(x=>({type:'loan_disbursement',id:x.id,loan_id:l.id,date:x.date,amount:x.amt})),(l.pays||[]).map(x=>({type:'loan_repayment',id:x.id,loan_id:l.id,date:x.date,amount:x.amt}))].flat()),
        ...archives.flatMap(a=>[...a.contribs.map(x=>({type:'archived_contribution',id:x.id,date:x.date,amount:x.amt,note:x.note,archive:a.label})),...a.loans.flatMap(l=>[(l.tranches||[]).map(x=>({type:'archived_loan_disbursement',id:x.id,loan_id:l.id,date:x.date,amount:x.amt,archive:a.label})),(l.pays||[]).map(x=>({type:'archived_loan_repayment',id:x.id,loan_id:l.id,date:x.date,amount:x.amt,archive:a.label}))].flat())])
      ].sort((a,b)=>String(a.date).localeCompare(String(b.date)));
      return json(res,200,{member:{id:member.id,name:member.full_name,staff_id:member.staff_id,phone:member.phone,next_of_kin:member.next_of_kin,role:member.role,account_number:member.account_number},balances:{current_contributions:(currentContributionTotal/100).toFixed(2),lifetime_contributions:(contributionTotal/100).toFixed(2),current_repayments:(repaymentTotal/100).toFixed(2),archived_repayments:(archivedRepaymentTotal/100).toFixed(2),outstanding_principal:(outstandingPrincipal/100).toFixed(2),current_interest_share:interestShares[member.id]||'0.00',lifetime_interest_share:(allTimeInterestShare/100).toFixed(2)},contributions,loans:memberLoans,loan_requests:data.loanRequests.filter(x=>x.requester_member_id===member.id),interest_sharing:{current:interestShares[member.id]||'0.00',archives:archives.map(a=>({archive_id:a.id,label:a.label,amount:a.share})),lifetime:(allTimeInterestShare/100).toFixed(2)},take_home:{current_contributions:(currentContributionTotal/100).toFixed(2),current_interest_received:interestShares[member.id]||'0.00',current_amount:((currentContributionTotal+moneyCents(interestShares[member.id]||0))/100).toFixed(2),lifetime_contributions:(contributionTotal/100).toFixed(2),lifetime_interest_received:(allTimeInterestShare/100).toFixed(2),lifetime_amount:((contributionTotal+allTimeInterestShare)/100).toFixed(2)},archives,transaction_history:ledger});
    }
    if (route[0] === 'members' && route[1] && method === 'PATCH') { roleCheck(user); const b=await body(req), [old]=await db().execute('SELECT * FROM members WHERE id=?',[route[1]]); if(!old.length)throw fail(404,'Member not found'); const m=old[0];if(user.member_id===m.id)throw fail(403,'You cannot change your own member role or profile');if(b.role!==undefined&&b.role!==m.role)throw fail(403,'Administrator roles can only be changed in Settings by the current Administrator'); const name=String(b.name??m.full_name).trim().replace(/\s+/g,' '),staff=String(b.staff_id??m.staff_id).trim(), phone=String(b.phone??m.phone).trim(),kin=String(b.next_of_kin??m.next_of_kin).trim(),role=m.role;
      if(!name||name.length>160||!staff||staff.length>100||!phone||phone.length>40||!kin||kin.length>160||!['admin','assistant','member'].includes(role))throw fail(400,'Invalid member fields'); if(user.role==='admin'&&(role==='admin'||m.role==='admin'))throw fail(403,'Administrators cannot edit administrator roles'); if(user.role==='assistant'&&(role!=='member'||m.role!=='member'))throw fail(403,'Assistant administrators may edit member roles only');
      const c=await db().getConnection(); try{await c.beginTransaction();await c.execute('UPDATE members SET full_name=?,normalized_name=?,staff_id=?,phone=?,next_of_kin=?,role=? WHERE id=?',[name,norm(name),staff,phone,kin,role,route[1]]);await c.execute('UPDATE app_users SET display_name=?,username=?,role=? WHERE member_id=?',[name,staff.toLowerCase(),role,route[1]]);await c.commit();}catch(e){await c.rollback();if(e.code==='ER_DUP_ENTRY')throw fail(409,'Name or staff ID already in use');throw e}finally{c.release()} return json(res,200,{id:route[1],name,staff_id:staff,phone,next_of_kin:kin,account_number:m.account_number,role}); }
    if(route[0]==='contributions'&&route[1]==='corrections'&&method==='GET'){roleCheck(user,WRITERS);const [items]=await db().execute('SELECT id,contribution_id,previous_values,corrected_values,error_description,correction_type,correction_note,actor_role,actor_name,actor_id,created_at FROM contribution_corrections ORDER BY created_at DESC LIMIT 500');return json(res,200,{items});}
    if(route[0]==='contributions'&&route[1]&&route[2]==='corrections'&&method==='POST'){
      roleCheck(user,WRITERS);const b=await body(req),actorRole=String(b.actor_role||'');if(actorRole!==user.role)throw fail(403,'Selected role must match your authenticated account role');
      const errorDescription=String(b.error_description||'').trim(),correctionType=String(b.correction_type||'').trim(),correctionNote=String(b.correction_note||'').trim();
      if(!errorDescription||errorDescription.length>1000||!['AMOUNT','DATE','PAYMENT_DETAILS','MEMBER_ASSIGNMENT','NOTE','OTHER'].includes(correctionType)||!correctionNote||correctionNote.length>1000)throw fail(400,'Error description, valid correction type, and correction note are required');
      const c=await db().getConnection();try{await c.beginTransaction();const [rows]=await c.execute('SELECT * FROM contributions WHERE id=? FOR UPDATE',[route[1]]);if(!rows.length)throw fail(404,'Contribution not found');const old=rows[0];if(old.archived_at)throw fail(409,'Archived contributions cannot be corrected');
        const memberId=intId(b.member_id??old.member_id),amt=amount(b.amount??old.amount),d=date(b.date??String(old.contribution_date).slice(0,10)),note=String(b.note??old.note??'').trim().slice(0,500),payment=contributionPaymentFields(b,{...old,contribution_mode:old.contribution_mode||'CASH'});
        const [member]=await c.execute('SELECT id FROM members WHERE id=? AND is_active=1',[memberId]);if(!member.length)throw fail(400,'Select an active member');
        const previous={member_id:old.member_id,amount:String(old.amount),contribution_date:String(old.contribution_date).slice(0,10),note:old.note,contribution_mode:old.contribution_mode||'CASH',momo_network:old.momo_network||null,momo_phone:old.momo_phone||null,momo_transaction_id:old.momo_transaction_id||null};
        const corrected={member_id:memberId,amount:amt,contribution_date:d,note,...payment};
        const cols=await contributionMetadataColumns(c);if(!hasContributionMetadata(cols))throw contributionMigrationRequired();
        await c.execute('UPDATE contributions SET member_id=?,amount=?,contribution_date=?,note=?,contribution_mode=?,momo_network=?,momo_phone=?,momo_transaction_id=?,last_corrected_at=CURRENT_TIMESTAMP,last_corrected_by_user_id=?,last_corrected_by_name=?,last_corrected_by_role=? WHERE id=?',[memberId,amt,d,note,payment.contribution_mode,payment.momo_network,payment.momo_phone,payment.momo_transaction_id,user.id,user.name,user.role,route[1]]);
        await c.execute('INSERT INTO contribution_corrections(id,contribution_id,previous_values,corrected_values,error_description,correction_type,correction_note,actor_role,actor_name,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?)',[id(),route[1],JSON.stringify(previous),JSON.stringify(corrected),errorDescription,correctionType,correctionNote,user.role,user.name,user.id]);await syncMonthlyFinancialSummaries(c,[{period:String(old.contribution_date).slice(0,7),members:[old.member_id]},{period:d.slice(0,7),members:[memberId]}]);await c.commit();return json(res,200,{id:old.id,...corrected});
      }catch(e){await c.rollback();throw e}finally{c.release()}}
    if(route[0]==='contributions'&&route[1]&&method==='PATCH')throw fail(403,'Use Make corrections to change a contribution record');
    if(route[0]==='contributions'&&route[1]&&route[2]==='restore'&&method==='POST')throw fail(403,'Contribution records cannot be deleted; use Make corrections instead.');
    if (route[0] === 'contributions' && method === 'GET') { roleCheck(user,ALL_ROLES); const cols=await contributionMetadataColumns(db());const [r]=await db().query(`SELECT c.*,m.account_number AS member_account_number FROM contributions AS c JOIN members AS m ON m.id=c.member_id ${cols.has('archived_at')?'WHERE c.`archived_at` IS NULL ':''}ORDER BY c.contribution_date`);const items=r.map(x=>({...x,contribution_mode:x.contribution_mode||'CASH',momo_network:x.momo_network||null,momo_phone:x.momo_phone||null,momo_transaction_id:x.momo_transaction_id||null}));return json(res,200,{items:user.role==='member'?items.filter(x=>x.member_id===user.member_id):items}); }
    if (route[0] === 'contributions' && route.length === 1 && method === 'POST') { roleCheck(user);const b=await body(req),member=await memberIdFromPayload(db(),b),amt=amount(b.amount??b.amt),d=date(b.date),payment=contributionPaymentFields(b);canAccessMember(user,member);const cid=String(b.id||id()).slice(0,64),note=String(b.note||'').slice(0,500),c=await db().getConnection();try{await c.beginTransaction();await insertContributionRow(c,{id:cid,member_id:member,amount:amt,date:d,note,is_demo:b.is_demo?1:0,created_by_user_id:user.id,payment});await syncMonthlyFinancialSummaries(c);await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,201,{id:cid,member_id:member,amount:amt,date:d,note,...payment}); }
    if (route[0] === 'loan-requests' && route.length === 1 && method === 'GET') {
      roleCheck(user, ALL_ROLES);
      const [items] = await db().execute(`SELECT \`lr\`.*,\`m\`.\`full_name\` AS \`requester_name\`,\`m\`.\`staff_id\` AS \`requester_staff_id\`,\`m\`.\`account_number\` AS \`requester_account_number\`,\`au\`.\`display_name\` AS \`leadership_approver_name\`,\`mu\`.\`display_name\` AS \`member_approver_name\`,\`ru\`.\`display_name\` AS \`rejector_name\` FROM \`loan_requests\` AS \`lr\` JOIN \`members\` AS \`m\` ON \`m\`.\`id\`=\`lr\`.\`requester_member_id\` LEFT JOIN \`app_users\` AS \`au\` ON \`au\`.\`id\`=\`lr\`.\`admin_or_assistant_approved_by\` LEFT JOIN \`app_users\` AS \`mu\` ON \`mu\`.\`id\`=\`lr\`.\`member_approved_by\` LEFT JOIN \`app_users\` AS \`ru\` ON \`ru\`.\`id\`=\`lr\`.\`rejected_by\` ORDER BY \`lr\`.\`created_at\` DESC`);
      const [approvals] = await db().execute('SELECT `request_id`,`approval_type`,`decision`,`actor_id`,`actor_role`,`actor_name`,`note`,`created_at` FROM `loan_request_approvals` ORDER BY `created_at`,`id`');
      return json(res, 200, { items: (user.role === 'member' ? items.filter(x => x.requester_member_id === user.member_id || (x.status === 'PENDING' && x.requester_role !== 'member' && x.requester_member_id !== user.member_id)) : items).map(x => ({ ...x, approvals: approvals.filter(a => a.request_id === x.id) })) });
    }
    if (route[0] === 'loan-requests' && route.length === 1 && method === 'POST') return createLoanRequest(req, res, user);
    if (route[0] === 'loan-requests' && route[1] && route[2] === 'decision' && method === 'POST') return decideLoanRequest(req, res, user, intId(route[1]));
    if(route[0]==='loans'&&method==='GET'){roleCheck(user,ALL_ROLES);const s=await snapshot();return json(res,200,{items:user.role==='member'?s.loans.filter(x=>x.mid===user.member_id):s.loans});}
    if(route[0]==='loans'&&route.length===1&&method==='POST'){roleCheck(user);const b=await body(req),member=await memberIdFromPayload(db(),b);canAccessMember(user,member);const c=await db().getConnection(),loan=String(b.id||id()).slice(0,64);try{await c.beginTransaction();await c.execute('INSERT INTO loans(id,member_id,is_demo,created_by_user_id) VALUES(?,?,?,?)',[loan,member,b.is_demo?1:0,user.id]);const amt=amount(b.amount??b.amt),d=date(b.date||b.start_date),[rr]=await c.execute('SELECT COALESCE(MAX(sequence_no),0)+1 AS n FROM loan_tranches WHERE loan_id=?',[loan]);await c.execute('INSERT INTO loan_tranches(id,loan_id,amount,start_date,sequence_no,is_demo,created_by_user_id) VALUES(?,?,?,?,?,?,?)',[String(b.tranche_id||id()).slice(0,64),loan,amt,d,rr[0].n,b.is_demo?1:0,user.id]);await recalculateLoanRepayments(c,loan);await syncMonthlyFinancialSummaries(c);await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,201,{id:loan,mid:member,account_number:b.account_number||null,tranches:[{amt:amount(b.amount??b.amt),date:b.date||b.start_date}],pays:[]});}
    if(route[0]==='loans'&&route[1]&&route[2]==='tranches'&&method==='POST'){roleCheck(user);const b=await body(req),[lr]=await db().execute('SELECT l.member_id,m.account_number FROM loans AS l JOIN members AS m ON m.id=l.member_id WHERE l.id=?',[route[1]]);if(!lr.length)throw fail(404,'Loan not found');canAccessMember(user,lr[0].member_id);const amt=amount(b.amount??b.amt),d=date(b.date||b.start_date),c=await db().getConnection(),tid=String(b.id||id()).slice(0,64);try{await c.beginTransaction();const [[n]]=await c.execute('SELECT COALESCE(MAX(sequence_no),0)+1 AS n FROM loan_tranches WHERE loan_id=? FOR UPDATE',[route[1]]);await c.execute('INSERT INTO loan_tranches(id,loan_id,amount,start_date,sequence_no,is_demo,created_by_user_id) VALUES(?,?,?,?,?,?,?)',[tid,route[1],amt,d,n.n,b.is_demo?1:0,user.id]);await recalculateLoanRepayments(c,route[1]);await syncMonthlyFinancialSummaries(c);await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,201,{id:tid,member_id:lr[0].member_id,account_number:lr[0].account_number,amt,date:d});}
    if(route[0]==='loans'&&route[1]&&route[2]==='repayments'&&route[3]==='preview'&&method==='POST'){roleCheck(user);const b=await body(req),[lr]=await db().execute('SELECT member_id FROM loans WHERE id=?',[route[1]]);if(!lr.length)throw fail(404,'Loan not found');canAccessMember(user,lr[0].member_id);const amt=amount(b.amount??b.amt),d=date(b.date);return json(res,200,await repaymentPreview(db(),route[1],d,amt));}
    if(route[0]==='loans'&&route[1]&&route[2]==='repayments'&&method==='POST'){roleCheck(user);const b=await body(req),amt=amount(b.amount??b.amt),d=date(b.date),rid=String(b.id||id()).slice(0,64),c=await db().getConnection();let allocation;try{await c.beginTransaction();const [lr]=await c.execute('SELECT member_id FROM loans WHERE id=? FOR UPDATE',[route[1]]);if(!lr.length)throw fail(404,'Loan not found');canAccessMember(user,lr[0].member_id);allocation=await repaymentPreview(c,route[1],d,amt);const [existing]=await c.execute('SELECT id,loan_id,amount,repayment_date FROM repayments WHERE id=?',[rid]);if(existing.length){if(existing[0].loan_id!==route[1]||moneyCents(existing[0].amount)!==moneyCents(amt)||String(existing[0].repayment_date)!==d)throw fail(409,'A different repayment already uses that ID');await c.commit();return json(res,200,{id:rid,amt,date:d,...allocation});}await c.execute('INSERT INTO repayments(id,loan_id,amount,repayment_date,interest_portion,principal_portion,balance_after,is_demo,created_by_user_id) VALUES(?,?,?,?,?,?,?,?,?)',[rid,route[1],amt,d,allocation.interest_portion,allocation.principal_portion,allocation.balance_after,b.is_demo?1:0,user.id]);await recalculateLoanRepayments(c,route[1]);await syncMonthlyFinancialSummaries(c);await c.commit();}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,201,{id:rid,amt,date:d,...allocation});}
    if(route[0]==='loans'&&route[1]&&route[2]==='repayments'&&method==='GET'){roleCheck(user,ALL_ROLES);const [loan]=await db().execute('SELECT l.member_id,m.account_number FROM loans AS l JOIN members AS m ON m.id=l.member_id WHERE l.id=?',[route[1]]);if(!loan.length)throw fail(404,'Loan not found');canAccessMember(user,loan[0].member_id);const [r]=await db().execute('SELECT r.*,m.account_number AS member_account_number FROM repayments AS r JOIN loans AS l ON l.id=r.loan_id JOIN members AS m ON m.id=l.member_id WHERE r.loan_id=? ORDER BY r.repayment_date',[route[1]]);return json(res,200,{member_id:loan[0].member_id,account_number:loan[0].account_number,items:r});}
    if(route[0]==='loans'&&route[1]&&route[2]==='tranches'&&route[3]&&route[4]==='restore'&&method==='POST'){roleCheck(user,['owner','admin']);return restoreLoanItem(res,user,route[3],'loan_tranche');}
    if(route[0]==='loans'&&route[1]&&route[2]==='repayments'&&route[3]&&route[4]==='restore'&&method==='POST'){roleCheck(user,['owner','admin']);return restoreLoanItem(res,user,route[3],'repayment');}
    if(route[0]==='loans'&&route[1]&&route[2]==='tranches'&&route[3]&&method==='DELETE')return deleteLoanItem(res,user,route[1],route[3],'loan_tranche');
    if(route[0]==='loans'&&route[1]&&route[2]==='repayments'&&route[3]&&method==='DELETE')return deleteLoanItem(res,user,route[1],route[3],'repayment');
    if(route[0]==='buffer'&&route.length===1&&method==='GET'){roleCheck(user,ALL_ROLES);const workflow=await bufferWorkflow(db());if(user.role==='member')delete workflow.metrics;return json(res,200,{bufferWorkflow:workflow});}
    if(route[0]==='buffer'&&route[1]==='requests'&&route.length===2&&method==='POST'){
      roleCheck(user,['owner','admin','assistant']);const b=await body(req),c=await db().getConnection(),requestId=id();
      try{
        await c.beginTransaction();
        const [[settings]] = await c.execute('SELECT `buffer_mode`,`buffer_value` FROM `financial_settings` WHERE `id`=1 FOR UPDATE');
        if(!settings)throw fail(409,'Financial settings are not initialized');
        const [pending] = await c.execute("SELECT `id` FROM `buffer_approval_requests` WHERE `status`='PENDING_APPROVAL' LIMIT 1 FOR UPDATE");
        if(pending.length)throw fail(409,'A Buffer Approval Request is already awaiting a decision');
        const metrics=await bufferMetrics(c),availableCents=bufferCents(metrics.available_buffer);
        if(availableCents<=0n)throw fail(409,'There is no unapplied GHC buffer available for settlement');
        const entries=validateSettlementEntries(b.settlement,availableCents),memberIds=entries.filter(x=>x.member_id).map(x=>x.member_id);
        const registered=new Map();
        if(memberIds.length){const [members]=await c.execute(`SELECT \`id\`,\`full_name\`,\`account_number\` FROM \`members\` WHERE \`is_active\`=1 AND \`id\` IN (${memberIds.map(()=>'?').join(',')})`,memberIds);for(const member of members)registered.set(member.id,member);if(registered.size!==memberIds.length)throw fail(400,'Choose active registered members for every selected account');}
        const ranked=await topBufferContributors(c);
        await c.execute('INSERT INTO `buffer_approval_requests` (`id`,`requested_by_user_id`,`requested_by_role`,`requested_by_name`,`buffer_mode`,`buffer_value`,`calculation_base`,`buffer_amount`) VALUES (?,?,?,?,?,?,?,?)',[requestId,user.id,user.role,user.name,settings.buffer_mode,settings.buffer_value,metrics.calculation_base,metrics.available_buffer]);
        for(const entry of entries){const member=entry.member_id?registered.get(entry.member_id):null;await c.execute('INSERT INTO `buffer_settlement_items` (`id`,`request_id`,`recipient_member_id`,`recipient_name`,`account_number`,`amount`) VALUES (?,?,?,?,?,?)',[id(),requestId,member?.id||null,member?.full_name||entry.name,member?.account_number||null,entry.amount]);}
        for(let index=0;index<ranked.length;index++){const approver=ranked[index];await c.execute('INSERT INTO `buffer_approval_decisions` (`id`,`request_id`,`rank_num`,`approver_member_id`,`approver_user_id`,`approver_name`,`contribution_total`) VALUES (?,?,?,?,?,?,?)',[id(),requestId,index+1,approver.id,approver.user.id,approver.full_name,bufferMoney(approver.contribution_total)]);}
        await c.commit();return json(res,201,{ok:true,...await bufferWorkflow(db())});
      }catch(error){await c.rollback();throw error}finally{c.release()}
    }
    if(route[0]==='buffer'&&route[1]==='requests'&&route[2]&&route[3]==='decision'&&method==='POST'){
      const requestId=intId(route[2]),b=await body(req),decision=String(b.decision||'').toUpperCase();if(!['APPROVE','REJECT'].includes(decision))throw fail(400,'Decision must be APPROVE or REJECT');
      const c=await db().getConnection();let result;
      try{
        await c.beginTransaction();const [requests]=await c.execute('SELECT `id`,`status`,`buffer_amount`,`calculation_base` FROM `buffer_approval_requests` WHERE `id`=? FOR UPDATE',[requestId]);
        if(!requests.length)throw fail(404,'Buffer Approval Request not found');const request=requests[0];if(request.status!=='PENDING_APPROVAL')throw fail(409,'This Buffer Approval Request is no longer pending');
        const [approvals]=await c.execute('SELECT `id`,`decision` FROM `buffer_approval_decisions` WHERE `request_id`=? AND `approver_user_id`=? AND `approver_member_id`=? FOR UPDATE',[requestId,user.id,user.member_id||'']);
        if(!approvals.length)throw fail(403,'Only one of the three designated top contributors can decide this Buffer Approval Request');
        if(approvals[0].decision!=='PENDING')throw fail(409,'Your decision has already been recorded');
        await c.execute('UPDATE `buffer_approval_decisions` SET `decision`=?,`decision_at`=CURRENT_TIMESTAMP WHERE `id`=? AND `decision`=\'PENDING\'',[decision==='APPROVE'?'APPROVED':'REJECTED',approvals[0].id]);
        if(decision==='REJECT'){
          await c.execute("UPDATE `buffer_approval_requests` SET `status`='REJECTED',`rejected_at`=CURRENT_TIMESTAMP WHERE `id`=? AND `status`='PENDING_APPROVAL'",[requestId]);
          result={id:requestId,status:'REJECTED'};
        }else{
          const [[count]] = await c.execute("SELECT COUNT(*) AS `approved_count` FROM `buffer_approval_decisions` WHERE `request_id`=? AND `decision`='APPROVED'",[requestId]);
          if(Number(count.approved_count)===3){
            await c.execute('INSERT INTO `buffer_ledger` (`id`,`request_id`,`calculation_base`,`amount`) VALUES (?,?,?,?)',[id(),requestId,request.calculation_base,request.buffer_amount]);
            await c.execute("UPDATE `buffer_approval_requests` SET `status`='APPROVED_APPLIED',`approved_at`=CURRENT_TIMESTAMP,`applied_at`=CURRENT_TIMESTAMP WHERE `id`=? AND `status`='PENDING_APPROVAL'",[requestId]);
            result={id:requestId,status:'APPROVED_APPLIED',applied:true};
          }else result={id:requestId,status:'PENDING_APPROVAL',approved_count:Number(count.approved_count),required_approvals:3};
        }
        await c.commit();return json(res,200,{...result,...await bufferWorkflow(db())});
      }catch(error){await c.rollback();throw error}finally{c.release()}
    }
    if(route[0]==='settings'&&route[1]==='role-assignments'&&method==='GET'){const assignments=await roleAssignments(db());requireCurrentAdministrator(user,assignments.administrator?.id);return json(res,200,{roleAssignments:roleAssignmentPayload(assignments)});}
    if(route[0]==='settings'&&route[1]==='reassign-role'&&method==='POST'){
      const c=await db().getConnection();let result;
      try{
        await c.beginTransaction();
        const currentAssignments=await roleAssignments(c);
        requireCurrentAdministrator(user,currentAssignments.administrator?.id);
        const assignments=await roleAssignments(c,true,user?.id||null);
        requireCurrentAdministrator(user,assignments.administrator?.id);
        const b=await body(req),role=String(b.role||''),memberId=intId(b.member_id);
        if(!['admin','assistant'].includes(role))throw fail(400,'Role must be admin or assistant');
        assertRoleHoldersDiffer(memberId,role==='admin'?assignments.assistantAdministrator?.member_id:assignments.administrator?.member_id);
        const [members]=await c.execute('SELECT m.`id`,m.`full_name`,m.`staff_id`,m.`account_number`,m.`role` AS `member_role`,u.`id` AS `user_id`,u.`role` AS `user_role`,u.`is_active` AS `user_active` FROM `members` AS m LEFT JOIN `app_users` AS u ON u.`member_id`=m.`id` WHERE m.`id`=? AND m.`is_active`=1 FOR UPDATE',[memberId]);
        if(!members.length)throw fail(404,'Select an active registered member');
        const target=members[0];let targetUserId=target.user_id;
        if(targetUserId&&Number(target.user_active)!==1)throw fail(409,'The selected member sign-in account is inactive');
        if(!targetUserId){
          const username=String(target.staff_id).toLowerCase(),[conflicts]=await c.execute('SELECT `id` FROM `app_users` WHERE `username`=? OR `staff_id`=? LIMIT 1 FOR UPDATE',[username,target.staff_id]);
          if(conflicts.length)throw fail(409,'This registered member already has a conflicting sign-in account');
          targetUserId=id();
          await c.execute('INSERT INTO `app_users` (`id`,`member_id`,`display_name`,`username`,`staff_id`,`password_hash`,`role`,`setup_required`,`is_active`) VALUES (?,?,?,?,?,NULL,?,1,1)',[targetUserId,target.id,target.full_name,username,target.staff_id,role]);
        }
        const previous=role==='admin'?assignments.administrator:assignments.assistantAdministrator;
        if(previous?.id===targetUserId){await c.commit();result={unchanged:true,roleAssignments:roleAssignmentPayload(assignments)};return json(res,200,result);}
        const oldRoleValues=role==='admin'?['admin','owner']:['assistant'];
        const [oldHolders]=await c.execute('SELECT `id`,`member_id` FROM `app_users` WHERE `role` IN (?,?) AND `id`<>? FOR UPDATE',[oldRoleValues[0],oldRoleValues[1]||oldRoleValues[0],targetUserId]);
        for(const old of oldHolders){await c.execute('UPDATE `app_users` SET `role`=\'member\' WHERE `id`=?',[old.id]);if(old.member_id)await c.execute('UPDATE `members` SET `role`=\'member\' WHERE `id`=?',[old.member_id]);}
        await c.execute('UPDATE `app_users` SET `display_name`=?,`username`=?,`staff_id`=?,`role`=? WHERE `id`=?',[target.full_name,String(target.staff_id).toLowerCase(),target.staff_id,role,targetUserId]);
        await c.execute('UPDATE `members` SET `role`=? WHERE `id`=?',[role,target.id]);
        const settingKey=role==='admin'?ADMINISTRATOR_SETTING:ASSISTANT_ADMINISTRATOR_SETTING;
        if(assignments.tableAvailable)await c.execute('UPDATE `leadership_assignments` SET `app_user_id`=? WHERE `role_type`=?',[targetUserId,role==='admin'?'administrator':'assistant_administrator']);
        await c.execute('INSERT INTO `app_settings` (`setting_key`,`setting_value`,`updated_by_user_id`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `setting_value`=VALUES(`setting_value`),`updated_by_user_id`=VALUES(`updated_by_user_id`)',[settingKey,JSON.stringify(targetUserId),user.id]);
        const label=holder=>holder?`${holder.name} · Staff ID ${holder.staff_id||'—'}${holder.account_number?` · Account ${holder.account_number}`:''}`:'Unassigned';
        const next={id:targetUserId,name:target.full_name,staff_id:target.staff_id,account_number:target.account_number};
        await c.execute('INSERT INTO `role_change_audit` (`id`,`role_type`,`role_changed`,`previous_holder_id`,`previous_holder`,`new_holder_id`,`new_holder`,`changed_by_user_id`,`changed_by`,`previous_member_id`,`previous_name`,`new_member_id`,`new_name`,`changed_by_id`,`changed_by_name`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[id(),role==='admin'?'administrator':'assistant_administrator',role,previous?.id||null,label(previous),targetUserId,label(next),user.id,user.name,previous?.member_id||null,previous?.name||'Unassigned',target.id,target.full_name,user.id,user.name]);
        await c.commit();
        const updated=await roleAssignments(c);result={ok:true,roleAssignments:roleAssignmentPayload(updated)};
        return json(res,200,result);
      }catch(e){await c.rollback();throw e}finally{c.release()}
    }
    if(route[0]==='settings'&&method==='GET'){requireSettingsAccess(user);const s=await snapshot();return json(res,200,{settings:s.cfg});}
    if(route[0]==='settings'&&method==='PATCH'){requireSettingsAccess(user);const b=await body(req);if(!Number.isFinite(Number(b.half))||!Number.isFinite(Number(b.full))||Number(b.half)<0||Number(b.full)<0||Number(b.half)>9999999999.99||Number(b.full)>9999999999.99||!['pct','amt'].includes(b.bt)||!Number.isFinite(Number(b.buf))||Number(b.buf)<0||Number(b.buf)>9999999999.99||b.bt==='pct'&&Number(b.buf)>100||b.jan!==undefined&&![true,false,0,1].includes(b.jan)||b.theme!==undefined&&!['light','dark','system'].includes(b.theme))throw fail(400,'Invalid rates, buffer, January reset flag, or theme');const c=await db().getConnection();try{await c.beginTransaction();await c.execute('UPDATE financial_settings SET half_month_rate_pct=?,full_month_rate_pct=?,buffer_mode=?,buffer_value=?,january_reset_enabled=? WHERE id=1',[Number(b.half).toFixed(2),Number(b.full).toFixed(2),b.bt,Number(b.buf).toFixed(2),b.jan?1:0]);const [loans]=await c.query('SELECT id FROM loans');for(const loan of loans)await recalculateLoanRepayments(c,loan.id);await syncMonthlyFinancialSummaries(c);if(b.theme!==undefined)await c.execute('INSERT INTO app_settings(setting_key,setting_value,updated_by_user_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id)',['theme',JSON.stringify(b.theme),user.id]);if(b.pin!==undefined){const pin=String(b.pin);if(pin.length>128)throw fail(400,'PIN is too long');const ph=pin?hashPassword(pin):'', [old]=await c.execute("SELECT setting_value FROM app_settings WHERE setting_key='session_pin_hash' FOR UPDATE");const value=JSON.stringify(ph);if(old.length)await c.execute("UPDATE app_settings SET setting_value=?,updated_by_user_id=? WHERE setting_key='session_pin_hash'",[value,user.id]);else await c.execute("INSERT INTO app_settings(setting_key,setting_value,updated_by_user_id) VALUES('session_pin_hash',?,?)",[value,user.id]);}await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,200,{ok:true});}
    if(route[0]==='profile'&&method==='GET'){return json(res,200,{id:1,app_name:APP_INFO.name,app_version:APP_VERSION_LABEL,description:APP_INFO.description,features:APP_INFO.features,developer_name:APP_INFO.developerName,developer_title:APP_INFO.developerTitle,developer_organization:APP_INFO.developerOrganization,developer_phone:APP_INFO.developerPhone,developer_phone2:APP_INFO.developerPhone2,developer_website:'',acknowledgements:APP_INFO.acknowledgements,closing_motto:APP_INFO.motto});}
    if(route[0]==='profile'&&method==='PATCH')throw fail(403,'About and developer details are read-only application metadata');
    if(route[0]==='deleted-records'&&method==='GET'){roleCheck(user,['owner','admin']);const s=await snapshot();return json(res,200,{items:s.trash});}
    if(route[0]==='deleted-records'&&route[1]&&route[2]==='restore'&&method==='POST'){roleCheck(user,['owner','admin']);const c=await db().getConnection();try{await c.beginTransaction();const [r]=await c.execute('SELECT * FROM deleted_records WHERE id=? AND restored_at IS NULL FOR UPDATE',[route[1]]);if(!r.length)throw fail(404,'Deleted record not found');await archiveRestore(r[0],user,c);if(r[0].loan_id)await recalculateLoanRepayments(c,r[0].loan_id);const record=r[0].record_snapshot,snap=typeof record==='string'?JSON.parse(record):record,dateValue=r[0].record_type==='loan_tranche'?snap.start_date:snap.repayment_date;await syncMonthlyFinancialSummaries(c,[{period:String(dateValue).slice(0,7),members:[r[0].member_id]}]);await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,200,{ok:true});}
    if(route[0]==='archives'&&method==='POST'){requireSettingsAccess(user);const [[settings]]=await db().execute('SELECT january_reset_enabled FROM financial_settings WHERE id=1');if(!Number(settings?.january_reset_enabled))throw fail(403,'January reset is disabled in settings');const b=await body(req),c=await db().getConnection(),aid=id();try{await c.beginTransaction();await syncMonthlyFinancialSummaries(c);const share=await calculateInterestShares(c);const [closed]=await c.execute('SELECT id FROM loans');const activeIds=closed.map(x=>x.id);
        const asOf=new Date().toISOString().slice(0,10),valid=[];
        for(const loanId of activeIds)if(await loanPrincipalCents(c,loanId,asOf)===0)valid.push(loanId);
        await c.execute('INSERT INTO year_archives(id,label,closed_at,closed_by_user_id,closed_by_name) VALUES(?,?,CURRENT_TIMESTAMP,?,?)',[aid,String(b.label||`Closed ${new Date().toISOString().slice(0,10)}`).slice(0,160),user.id,user.name]);
        const [contribs]=await c.query('SELECT * FROM contributions WHERE archived_at IS NULL FOR UPDATE'),archiveContributionColumns=await contributionMetadataColumns(c,'archive_contributions');for(const x of contribs){const payment=contributionPaymentFields(x);await insertArchivedContributionRow(c,{id:id(),archive_id:aid,original_contribution_id:x.id,member_id:x.member_id,amount:x.amount,date:x.contribution_date,note:x.note,payment},false,archiveContributionColumns);}
        for(const loanId of valid){const [[l]]=await c.execute('SELECT * FROM loans WHERE id=?',[loanId]);if(!l)continue;const alid=id();await c.execute('INSERT INTO archive_loans(id,archive_id,original_loan_id,member_id) VALUES(?,?,?,?)',[alid,aid,l.id,l.member_id]);const [ts]=await c.execute('SELECT * FROM loan_tranches WHERE loan_id=?',[loanId]);for(const t of ts)await c.execute('INSERT INTO archive_loan_tranches(id,archive_loan_id,amount,start_date,sequence_no) VALUES(?,?,?,?,?)',[id(),alid,t.amount,t.start_date,t.sequence_no]);const [rs]=await c.execute('SELECT * FROM repayments WHERE loan_id=?',[loanId]);for(const r of rs)await c.execute('INSERT INTO archive_repayments(id,archive_loan_id,amount,repayment_date,interest_portion) VALUES(?,?,?,?,?)',[id(),alid,r.amount,r.repayment_date,r.interest_portion||0]);await c.execute('DELETE FROM repayments WHERE loan_id=?',[loanId]);await c.execute('DELETE FROM loan_tranches WHERE loan_id=?',[loanId]);await c.execute('DELETE FROM loans WHERE id=?',[loanId]);}
        for(const [mid,val] of Object.entries(share))if(Number(val)>=0)await c.execute('INSERT INTO archive_interest_shares(archive_id,member_id,amount) VALUES(?,?,?)',[aid,mid,val]);await c.execute('UPDATE contributions SET archived_at=CURRENT_TIMESTAMP WHERE archived_at IS NULL');await syncMonthlyFinancialSummaries(c);await c.commit();return json(res,201,{id:aid,label:b.label,share});
      }catch(e){await c.rollback();throw e}finally{c.release()}}
    if(route[0]==='migrate-local'&&method==='POST'){
      requireSettingsAccess(user);const b=await body(req),data=b.data||b;
      if(!data||!Array.isArray(data.members)||!Array.isArray(data.contribs)||!Array.isArray(data.loans))throw fail(400,'Payload must be exported gb6 data');
      const c=await db().getConnection(),map=new Map(),loanMap=new Map();let imported={members:0,contributions:0,loans:0,tranches:0,repayments:0};
      try{await c.beginTransaction();await lockAccountAllocator(c);
        for(const m of data.members){const staff=String(m.staff||m.staff_id||'').trim(),name=String(m.name||'').trim().replace(/\s+/g,' ');if(!name||!staff)continue;let [[existing]]=await c.execute('SELECT id,account_number FROM members WHERE id=? OR staff_id=? OR normalized_name=? LIMIT 1',[String(m.id||''),staff,norm(name)]);if(existing){map.set(String(m.id),existing.id);continue;}
          const account=await allocateUniqueAccountNumber(c);
          const mid=String(m.id||id()).slice(0,64),role='member';await c.execute('INSERT IGNORE INTO members(id,account_number,full_name,normalized_name,staff_id,phone,next_of_kin,role,is_demo) VALUES(?,?,?,?,?,?,?,?,?)',[mid,account,name,norm(name),staff,String(m.phone||'').slice(0,40)||'Unknown',String(m.kin||m.next_of_kin||'').slice(0,160)||'Unknown',role,m.demo?1:0]);
          const [[actual]]=await c.execute('SELECT id FROM members WHERE id=? OR staff_id=? OR normalized_name=? LIMIT 1',[mid,staff,norm(name)]);if(actual){map.set(String(m.id),actual.id);if(actual.id===mid){await c.execute('INSERT IGNORE INTO app_users(id,member_id,display_name,username,password_hash,role,setup_required,is_active) VALUES(?,?,?,?,NULL,?,1,1)',[id(),mid,name,staff.toLowerCase(),role]);imported.members++;}}
        }
        const contributionColumns=await contributionMetadataColumns(c),archiveContributionColumns=await contributionMetadataColumns(c,'archive_contributions');
        for(const x of data.contribs){const mid=map.get(String(x.mid));if(!mid)continue;const payment=contributionPaymentFields(x),[res]=await insertContributionRow(c,{id:String(x.id||id()).slice(0,64),member_id:mid,amount:legacyAmount(x.amt),date:date(x.date),note:String(x.note||'').slice(0,500),is_demo:x.demo?1:0,created_by_user_id:null,payment},true,contributionColumns);imported.contributions+=res.affectedRows;}
        for(const L of data.loans){const mid=map.get(String(L.mid));if(!mid)continue;const lid=String(L.id||id()).slice(0,64);loanMap.set(String(L.id),lid);const [loanRes]=await c.execute('INSERT IGNORE INTO loans(id,member_id,is_demo) VALUES(?,?,?)',[lid,mid,L.demo?1:0]);imported.loans+=loanRes.affectedRows;
          let seq=0;for(const t of L.tranches||[]){seq++;const [trancheRes]=await c.execute('INSERT IGNORE INTO loan_tranches(id,loan_id,amount,start_date,sequence_no,is_demo) VALUES(?,?,?,?,?,?)',[String(t.id||id()).slice(0,64),lid,legacyAmount(t.amt),date(t.date),seq,t.demo||L.demo?1:0]);imported.tranches+=trancheRes.affectedRows;}
          for(const r of L.pays||[]){const [repaymentRes]=await c.execute('INSERT IGNORE INTO repayments(id,loan_id,amount,repayment_date,is_demo) VALUES(?,?,?,?,?)',[String(r.id||id()).slice(0,64),lid,legacyAmount(r.amt),date(r.date),r.demo||L.demo?1:0]);imported.repayments+=repaymentRes.affectedRows;}await recalculateLoanRepayments(c,lid);
        }
        for(const a of data.archive||[]){const aid=String(a.id||id()).slice(0,64),closed=a.at&&Date.parse(a.at)?new Date(a.at):new Date();await c.execute('INSERT IGNORE INTO year_archives(id,label,closed_at,closed_by_user_id,closed_by_name) VALUES(?,?,?,?,?)',[aid,String(a.label||'Imported archive').slice(0,160),closed,user.id,String(a.by||user.name).slice(0,160)]);
          for(const x of a.contribs||[]){const mid=map.get(String(x.mid));if(mid){const payment=contributionPaymentFields(x);await insertArchivedContributionRow(c,{id:String(x.id||id()).slice(0,64),archive_id:aid,original_contribution_id:x.id||null,member_id:mid,amount:legacyAmount(x.amt),date:date(x.date),note:String(x.note||'').slice(0,500),payment},true,archiveContributionColumns);}}
          for(const L of a.loans||[]){const mid=map.get(String(L.mid));if(!mid)continue;const alid=String(L.id||id()).slice(0,64);await c.execute('INSERT IGNORE INTO archive_loans(id,archive_id,original_loan_id,member_id) VALUES(?,?,?,?)',[alid,aid,L.id||null,mid]);let seq=0;for(const t of L.tranches||[]){seq++;await c.execute('INSERT IGNORE INTO archive_loan_tranches(id,archive_loan_id,amount,start_date,sequence_no) VALUES(?,?,?,?,?)',[String(t.id||id()).slice(0,64),alid,legacyAmount(t.amt),date(t.date),seq]);}for(const r of L.pays||[])await c.execute('INSERT IGNORE INTO archive_repayments(id,archive_loan_id,amount,repayment_date) VALUES(?,?,?,?)',[String(r.id||id()).slice(0,64),alid,legacyAmount(r.amt),date(r.date)]);}
        for(const [localMid,value] of Object.entries(a.share||{})){const mid=map.get(String(localMid)),n=Number(value);if(!Number.isFinite(n)||n<0||n>9999999999.99)throw fail(400,'Imported archive shares must be non-negative DECIMAL(12,2) amounts');if(mid)await c.execute('INSERT IGNORE INTO archive_interest_shares(archive_id,member_id,amount) VALUES(?,?,?)',[aid,mid,n.toFixed(2)]);}
        }
        for(const t of data.trash||[]){const rec=t.rec||{},kind={contribs:'contribution',pays:'repayment',tranches:'loan_tranche'}[t.k],mid=map.get(String(rec.mid||data.loans.find(x=>String(x.id)===String(t.pid))?.mid||''));if(!kind||!mid)continue;const lid=loanMap.get(String(t.pid))||null,snap=kind==='contribution'?{amount:legacyAmount(rec.amt),contribution_date:date(rec.date),note:rec.note||'',is_demo:rec.demo?1:0}:kind==='repayment'?{amount:legacyAmount(rec.amt),repayment_date:date(rec.date),is_demo:rec.demo?1:0}:{amount:legacyAmount(rec.amt),start_date:date(rec.date),sequence_no:1,is_demo:rec.demo?1:0},roleMap={'Default administrator':'owner','Administrator':'admin','Assistant administrator':'assistant','Member':'member'};await c.execute('INSERT IGNORE INTO deleted_records(id,record_type,original_record_id,loan_id,member_id,record_snapshot,description,deleted_by_user_id,deleted_by_name,deleted_by_role,deleted_at,restored_at,restored_by_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',[String(t.tid||id()).slice(0,64),kind,String(rec.id||id()).slice(0,64),lid,mid,JSON.stringify(snap),String(t.desc||kind).slice(0,500),user.id,String(t.by||'Imported user').slice(0,160),ALL_ROLES.includes(t.role)?t.role:roleMap[t.role]||'member',t.at&&Date.parse(t.at)?new Date(t.at):new Date(),t.rat&&Date.parse(t.rat)?new Date(t.rat):null,t.rby||null]);}
        if(data.cfg){const half=Number(data.cfg.half??1),full=Number(data.cfg.full??2.5),buf=Number(data.cfg.buf??0),bt=data.cfg.bt==='amt'?'amt':'pct';if(!Number.isFinite(half)||!Number.isFinite(full)||!Number.isFinite(buf)||half<0||full<0||buf<0||half>9999999999.99||full>9999999999.99||buf>9999999999.99||bt==='pct'&&buf>100)throw fail(400,'Imported rates or buffer are invalid');await c.execute('UPDATE financial_settings SET half_month_rate_pct=?,full_month_rate_pct=?,buffer_mode=?,buffer_value=?,january_reset_enabled=? WHERE id=1',[half.toFixed(2),full.toFixed(2),bt,buf.toFixed(2),data.cfg.jan?1:0]);if(data.cfg.theme!==undefined)await c.execute('INSERT INTO app_settings(setting_key,setting_value,updated_by_user_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id)',['theme',JSON.stringify(data.cfg.theme),user.id]);if(data.cfg.pin){const pin=String(data.cfg.pin);if(pin.length>128)throw fail(400,'Imported PIN is too long');await c.execute('INSERT INTO app_settings(setting_key,setting_value,updated_by_user_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value),updated_by_user_id=VALUES(updated_by_user_id)',['session_pin_hash',JSON.stringify(hashPassword(pin)),user.id]);}}
        await syncMonthlyFinancialSummaries(c);await c.commit();return json(res,200,{ok:true,imported,skipped_duplicates:true});
      }catch(e){await c.rollback();throw e}finally{c.release()}
    }
    return json(res,404,{error:'Endpoint not found'});
  } catch (e) { const status=e.status||(e.code==='ER_DUP_ENTRY'?409:500),known=!!e.status||e.code==='ER_DUP_ENTRY'||e.code==='CONFIGURATION_ERROR';return json(res,status,{error:known?e.message:'Internal server error',...(e.code?{code:e.code}:{})}); }
};

// Export the shared snapshot query for the mysql2 integration test.
module.exports.snapshot = snapshot;

async function deleteLoanItem(res,user,loanId,recordId,type){
  roleCheck(user);const c=await db().getConnection();try{await c.beginTransaction();const table=type==='loan_tranche'?'loan_tranches':'repayments';const [r]=await c.execute(`SELECT x.*,l.member_id FROM ${table} x JOIN loans l ON l.id=x.loan_id WHERE x.id=? AND x.loan_id=? FOR UPDATE`,[recordId,loanId]);if(!r.length)throw fail(404,'Loan record not found');const x=r[0];canAccessMember(user,x.member_id);const snap=type==='loan_tranche'?{amount:x.amount,start_date:x.start_date,sequence_no:x.sequence_no,is_demo:x.is_demo}:{amount:x.amount,repayment_date:x.repayment_date,is_demo:x.is_demo};await addDeleted(type,recordId,loanId,x.member_id,snap,user,c);await c.execute(`DELETE FROM ${table} WHERE id=?`,[recordId]);await recalculateLoanRepayments(c,loanId);await syncMonthlyFinancialSummaries(c,[{period:String(type==='loan_tranche'?x.start_date:x.repayment_date).slice(0,7),members:[x.member_id]}]);await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,200,{ok:true});
}
async function restoreLoanItem(res,user,id,type){const c=await db().getConnection();try{await c.beginTransaction();const [r]=await c.execute('SELECT * FROM deleted_records WHERE id=? AND record_type=? AND restored_at IS NULL FOR UPDATE',[id,type]);if(!r.length)throw fail(404,'Deleted record not found');canAccessMember(user,r[0].member_id);await archiveRestore(r[0],user,c);if(r[0].loan_id)await recalculateLoanRepayments(c,r[0].loan_id);const record=r[0].record_snapshot;const snap=typeof record==='string'?JSON.parse(record):record;const dateValue=type==='loan_tranche'?snap.start_date:snap.repayment_date;await syncMonthlyFinancialSummaries(c,[{period:String(dateValue).slice(0,7),members:[r[0].member_id]}]);await c.commit()}catch(e){await c.rollback();throw e}finally{c.release()}return json(res,200,{ok:true});}
