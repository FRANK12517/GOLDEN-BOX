'use strict';

const DEMO_BATCH = 'golden-box-demo-v1';
const PEOPLE = [
  { id: 'demo-member-001', name: 'Ama Mensah', staff: 'GB001', phone: '0244000001', kin: 'Kofi Mensah' },
  { id: 'demo-member-002', name: 'Kwame Owusu', staff: 'GB002', phone: '0244000002', kin: 'Esi Owusu' },
  { id: 'demo-member-003', name: 'Efua Boateng', staff: 'GB003', phone: '0244000003', kin: 'Yaw Boateng' },
  { id: 'demo-member-004', name: 'Yaw Asante', staff: 'GB004', phone: '0244000004', kin: 'Akua Asante' },
  { id: 'demo-member-005', name: 'Abena Darko', staff: 'GB005', phone: '0244000005', kin: 'Kojo Darko' }
];
const LOANS = [
  { id: 'demo-loan-2', person: 1, tranches: [[2000, '2026-03-10'], [1000, '2026-07-20']], repayments: [[400, '2026-04-28'], [400, '2026-05-28'], [400, '2026-06-28'], [500, '2026-08-28'], [500, '2026-09-28'], [500, '2026-10-28'], [500, '2026-11-28']] },
  { id: 'demo-loan-4', person: 3, tranches: [[1500, '2026-05-18']], repayments: [[300, '2026-06-30'], [300, '2026-07-30']] },
  { id: 'demo-loan-1', person: 0, tranches: [[1200, '2026-09-02'], [600, '2026-10-12']], repayments: [[350, '2026-10-30'], [350, '2026-11-30']] }
];
let schemaPromise;

function isSystemOwner(user) { return Boolean(user && user.id === 'owner'); }
function requireSystemOwner(user) {
  if (!user) throw Object.assign(new Error('Sign in required'), { status: 401 });
  if (!isSystemOwner(user)) throw Object.assign(new Error('Only the System Owner can load or reset sample data.'), { status: 403 });
  return user;
}
function ensureDemoDataSchema(pool) {
  if (!schemaPromise) schemaPromise = pool.execute("CREATE TABLE IF NOT EXISTS `demo_data_records` (`batch_key` VARCHAR(64) NOT NULL,`record_kind` ENUM('member','contribution','loan','tranche','repayment') NOT NULL,`record_id` VARCHAR(64) NOT NULL,`created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY (`batch_key`,`record_kind`,`record_id`),KEY `idx_demo_data_records_kind` (`record_kind`,`record_id`)) ENGINE=InnoDB").catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}
async function mark(conn, kind, recordId) {
  await conn.execute('INSERT IGNORE INTO `demo_data_records` (`batch_key`,`record_kind`,`record_id`) VALUES (?,?,?)', [DEMO_BATCH, kind, recordId]);
}
async function allocateAccount(conn) {
  await conn.execute("INSERT IGNORE INTO `system_counters` (`counter_key`,`counter_value`) VALUES ('account_number_sequence',1)");
  const [[counter]] = await conn.execute("SELECT `counter_value` FROM `system_counters` WHERE `counter_key`='account_number_sequence' FOR UPDATE");
  let sequence = BigInt(counter.counter_value), account;
  for (;;) {
    if (sequence > 9999999999999n) throw Object.assign(new Error('The 13-digit account number range is exhausted'), { status: 409 });
    account = sequence.toString().padStart(13, '0');
    const [used] = await conn.execute('SELECT `id` FROM `members` WHERE `account_number`=? LIMIT 1', [account]);
    if (!used.length) break;
    sequence++;
  }
  await conn.execute("UPDATE `system_counters` SET `counter_value`=? WHERE `counter_key`='account_number_sequence'", [(sequence + 1n).toString()]);
  await conn.execute("INSERT INTO `app_settings` (`setting_key`,`setting_value`) VALUES ('account_number_next',?) ON DUPLICATE KEY UPDATE `setting_value`=VALUES(`setting_value`)", [JSON.stringify((sequence + 1n).toString().padStart(13, '0'))]);
  return account;
}
async function demoMember(conn, person, index, result, owner) {
  const [tracked] = await conn.execute("SELECT `record_id` FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`='member' AND `record_id`=? FOR UPDATE", [DEMO_BATCH, person.id]);
  if (tracked.length) {
    const [existing] = await conn.execute('SELECT `id` FROM `members` WHERE `id`=? FOR UPDATE', [person.id]);
    if (existing.length) { result.skipped.members++; return existing[0].id; }
    await conn.execute("DELETE FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`='member' AND `record_id`=?", [DEMO_BATCH, person.id]);
  }
  const [existing] = await conn.execute('SELECT `id`,`is_demo` FROM `members` WHERE `id`=? OR `staff_id`=? OR `normalized_name`=? LIMIT 1 FOR UPDATE', [person.id, person.staff, person.name.toLocaleLowerCase('en')]);
  if (existing.length) {
    // Historical demo installs reused the GB001–GB005 staff IDs. Reuse that row
    // without claiming or deleting it; tagged demo transactions remain tracked.
    result.skipped.members++;
    return existing[0].id;
  }
  const account = await allocateAccount(conn);
  await conn.execute('INSERT INTO `members` (`id`,`account_number`,`full_name`,`normalized_name`,`staff_id`,`phone`,`next_of_kin`,`role`,`is_demo`) VALUES (?,?,?,?,?,?,?,\'member\',1)', [person.id, account, person.name, person.name.toLocaleLowerCase('en'), person.staff, person.phone, person.kin]);
  await mark(conn, 'member', person.id);
  result.loaded.members++;
  return person.id;
}
async function adoptLegacySamples(conn) {
  const known = [];
  for (let person = 0; person < PEOPLE.length; person++) for (let month = 1; month <= 11; month++) known.push(['contribution', `demo-c-${person}-${month}`]);
  for (const loan of LOANS) {
    known.push(['loan', loan.id]);
    loan.tranches.forEach((_, i) => known.push(['tranche', `${loan.id}-t${i + 1}`]));
    loan.repayments.forEach((_, i) => known.push(['repayment', `${loan.id}-r${i + 1}`]));
  }
  const tables = { contribution: 'contributions', loan: 'loans', tranche: 'loan_tranches', repayment: 'repayments' };
  for (const [kind, recordId] of known) {
    const table = tables[kind];
    const [rows] = await conn.execute('SELECT `id` FROM `' + table + '` WHERE `id`=? AND `is_demo`=1 LIMIT 1', [recordId]);
    if (rows.length) await mark(conn, kind, recordId);
  }
  const deletedKinds = { contribution: 'contribution', tranche: 'loan_tranche', repayment: 'repayment' };
  for (const [kind, recordId] of known) {
    if (!deletedKinds[kind]) continue;
    const [rows] = await conn.execute('SELECT `record_type`,`record_snapshot` FROM `deleted_records` WHERE `original_record_id`=?', [recordId]);
    const wasDemo = rows.some(row => {
      if (row.record_type !== deletedKinds[kind]) return false;
      let snapshot = row.record_snapshot;
      if (typeof snapshot === 'string') { try { snapshot = JSON.parse(snapshot); } catch { return false; } }
      return snapshot && Number(snapshot.is_demo) === 1;
    });
    if (wasDemo) await mark(conn, kind, recordId);
  }
}
async function insertIdempotent(conn, kind, table, recordId, selectSql, selectParams, insertSql, insertParams, result) {
  const [tracked] = await conn.execute('SELECT `record_id` FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`=? AND `record_id`=? FOR UPDATE', [DEMO_BATCH, kind, recordId]);
  const [existing] = await conn.execute(selectSql, selectParams);
  if (tracked.length && existing.length) { result.skipped[kind === 'tranche' ? 'tranches' : kind === 'repayment' ? 'repayments' : kind === 'contribution' ? 'contributions' : 'loans']++; return false; }
  if (tracked.length) await conn.execute('DELETE FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`=? AND `record_id`=?', [DEMO_BATCH, kind, recordId]);
  if (existing.length) {
    if (Number(existing[0].is_demo) !== 1) throw Object.assign(new Error(`Sample data ID conflicts with an existing non-sample ${table} record`), { status: 409 });
    await mark(conn, kind, recordId);
    result.skipped[kind === 'tranche' ? 'tranches' : kind === 'repayment' ? 'repayments' : kind === 'contribution' ? 'contributions' : 'loans']++;
    return false;
  }
  await conn.execute(insertSql, insertParams);
  await mark(conn, kind, recordId);
  result.loaded[kind === 'tranche' ? 'tranches' : kind === 'repayment' ? 'repayments' : kind === 'contribution' ? 'contributions' : 'loans']++;
  return true;
}
async function loadDemoData(user, { db, contributionMetadataColumns, hasContributionMetadata, repaymentPreview, recalculateLoanRepayments }) {
  requireSystemOwner(user);
  const conn = await db().getConnection();
  const result = { loaded: { members: 0, contributions: 0, loans: 0, tranches: 0, repayments: 0 }, skipped: { members: 0, contributions: 0, loans: 0, tranches: 0, repayments: 0 } };
  try {
    await conn.beginTransaction();
    await adoptLegacySamples(conn);
    const memberIds = [];
    for (let i = 0; i < PEOPLE.length; i++) memberIds[i] = await demoMember(conn, PEOPLE[i], i, result, user);
    const contributionColumns = await contributionMetadataColumns(conn);
    for (let month = 1; month <= 11; month++) for (let i = 0; i < PEOPLE.length; i++) {
      const recordId = `demo-c-${i}-${month}`, contributionDate = `2026-${String(month).padStart(2, '0')}-05`, value = [200, 150, 300, 100, 250][i];
      const sql = hasContributionMetadata(contributionColumns)
        ? 'INSERT INTO `contributions` (`id`,`member_id`,`amount`,`contribution_date`,`note`,`is_demo`,`created_by_user_id`,`contribution_mode`,`momo_network`,`momo_phone`,`momo_transaction_id`) VALUES (?,?,?,?,?,1,?,\'CASH\',NULL,NULL,NULL)'
        : 'INSERT INTO `contributions` (`id`,`member_id`,`amount`,`contribution_date`,`note`,`is_demo`,`created_by_user_id`) VALUES (?,?,?,?,?,1,?)';
      const inserted = await insertIdempotent(conn, 'contribution', 'contributions', recordId, 'SELECT `id`,`is_demo` FROM `contributions` WHERE `id`=? LIMIT 1', [recordId], sql, hasContributionMetadata(contributionColumns) ? [recordId, memberIds[i], value.toFixed(2), contributionDate, 'Monthly', user.id] : [recordId, memberIds[i], value.toFixed(2), contributionDate, 'Monthly', user.id], result);
      if (inserted) {
        const [guardTable] = await conn.query("SHOW TABLES LIKE 'contribution_record_guards'");
        if (guardTable.length) await conn.execute('INSERT IGNORE INTO `contribution_record_guards` (`contribution_id`) VALUES (?)', [recordId]);
      }
    }
    for (const loan of LOANS) {
      await insertIdempotent(conn, 'loan', 'loans', loan.id, 'SELECT `id`,`is_demo` FROM `loans` WHERE `id`=? LIMIT 1', [loan.id], 'INSERT INTO `loans` (`id`,`member_id`,`is_demo`,`created_by_user_id`) VALUES (?,?,1,?)', [loan.id, memberIds[loan.person], user.id], result);
      for (let i = 0; i < loan.tranches.length; i++) {
        const [value, startDate] = loan.tranches[i], recordId = `${loan.id}-t${i + 1}`;
        await insertIdempotent(conn, 'tranche', 'loan_tranches', recordId, 'SELECT `id`,`is_demo` FROM `loan_tranches` WHERE `id`=? LIMIT 1', [recordId], 'INSERT INTO `loan_tranches` (`id`,`loan_id`,`amount`,`start_date`,`sequence_no`,`is_demo`,`created_by_user_id`) VALUES (?,?,?,?,?,1,?)', [recordId, loan.id, value.toFixed(2), startDate, i + 1, user.id], result);
      }
      for (let i = 0; i < loan.repayments.length; i++) {
        const [value, payDate] = loan.repayments[i], recordId = `${loan.id}-r${i + 1}`;
        const [tracked] = await conn.execute("SELECT `record_id` FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`='repayment' AND `record_id`=? FOR UPDATE", [DEMO_BATCH, recordId]);
        const [existing] = await conn.execute('SELECT `id`,`is_demo` FROM `repayments` WHERE `id`=? LIMIT 1', [recordId]);
        if (tracked.length && existing.length) { result.skipped.repayments++; continue; }
        if (tracked.length) await conn.execute("DELETE FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`='repayment' AND `record_id`=?", [DEMO_BATCH, recordId]);
        if (existing.length) {
          if (Number(existing[0].is_demo) !== 1) throw Object.assign(new Error('Sample data ID conflicts with an existing non-sample repayment record'), { status: 409 });
          await mark(conn, 'repayment', recordId); result.skipped.repayments++; continue;
        }
        const allocation = await repaymentPreview(conn, loan.id, payDate, value.toFixed(2));
        await conn.execute('INSERT INTO `repayments` (`id`,`loan_id`,`amount`,`repayment_date`,`interest_portion`,`principal_portion`,`balance_after`,`is_demo`,`created_by_user_id`) VALUES (?,?,?,?,?,?,?,1,?)', [recordId, loan.id, value.toFixed(2), payDate, allocation.interest_portion, allocation.principal_portion, allocation.balance_after, user.id]);
        await mark(conn, 'repayment', recordId); result.loaded.repayments++;
      }
      await recalculateLoanRepayments(conn, loan.id);
    }
    await conn.commit();
    return result;
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}

async function deleteByIds(conn, table, column, ids) {
  if (!ids.length) return 0;
  const [result] = await conn.execute('DELETE FROM `' + table + '` WHERE `' + column + '` IN (' + ids.map(() => '?').join(',') + ')', ids);
  return result.affectedRows;
}
async function resetDemoData(user, { db, recalculateLoanRepayments }) {
  requireSystemOwner(user);
  const conn = await db().getConnection();
  const removed = { contributions: 0, repayments: 0, tranches: 0, loans: 0, members: 0 };
  const retained = { loans: 0, members: 0 };
  try {
    await conn.beginTransaction();
    await adoptLegacySamples(conn);
    const [tracked] = await conn.execute('SELECT `record_kind`,`record_id` FROM `demo_data_records` WHERE `batch_key`=? FOR UPDATE', [DEMO_BATCH]);
    const byKind = Object.fromEntries(['member', 'contribution', 'loan', 'tranche', 'repayment'].map(kind => [kind, tracked.filter(row => row.record_kind === kind).map(row => row.record_id)]));
    const dataIds = [...byKind.contribution, ...byKind.loan, ...byKind.tranche, ...byKind.repayment];
    if (dataIds.length) removed._audit = await deleteByIds(conn, 'deleted_records', 'original_record_id', dataIds);

    const [archiveLoans] = byKind.loan.length ? await conn.execute('SELECT `id` FROM `archive_loans` WHERE `original_loan_id` IN (' + byKind.loan.map(() => '?').join(',') + ')', byKind.loan) : [[]];
    const archiveLoanIds = archiveLoans.map(row => row.id);
    removed._archiveRepayments = await deleteByIds(conn, 'archive_repayments', 'archive_loan_id', archiveLoanIds);
    removed._archiveTranches = await deleteByIds(conn, 'archive_loan_tranches', 'archive_loan_id', archiveLoanIds);
    removed._archiveLoans = await deleteByIds(conn, 'archive_loans', 'id', archiveLoanIds);
    if (byKind.contribution.length) {
      removed._archiveContributions = await deleteByIds(conn, 'archive_contributions', 'original_contribution_id', byKind.contribution);
      removed._corrections = await deleteByIds(conn, 'contribution_corrections', 'contribution_id', byKind.contribution);
      removed._guards = await deleteByIds(conn, 'contribution_record_guards', 'contribution_id', byKind.contribution);
      removed.contributions = await deleteByIds(conn, 'contributions', 'id', byKind.contribution);
    }
    removed.repayments = await deleteByIds(conn, 'repayments', 'id', byKind.repayment);
    removed.tranches = await deleteByIds(conn, 'loan_tranches', 'id', byKind.tranche);
    for (const loanId of byKind.loan) {
      const [[counts]] = await conn.execute('SELECT (SELECT COUNT(*) FROM `loan_tranches` WHERE `loan_id`=?) + (SELECT COUNT(*) FROM `repayments` WHERE `loan_id`=?) + (SELECT COUNT(*) FROM `loan_requests` WHERE `loan_id`=? OR `target_loan_id`=?) AS `children`', [loanId, loanId, loanId, loanId]);
      if (Number(counts.children) > 0) { await conn.execute('UPDATE `loans` SET `is_demo`=0 WHERE `id`=?', [loanId]);if(recalculateLoanRepayments)await recalculateLoanRepayments(conn,loanId);retained.loans++; }
      else removed.loans += await deleteByIds(conn, 'loans', 'id', [loanId]);
    }
    for (const memberId of byKind.member) {
      const [[counts]] = await conn.execute('SELECT (SELECT COUNT(*) FROM `contributions` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `loans` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `loan_requests` WHERE `requester_member_id`=?) + (SELECT COUNT(*) FROM `archive_contributions` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `archive_loans` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `deleted_records` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `app_users` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `app_sessions` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `session_autosaves` WHERE `member_id`=?) + (SELECT COUNT(*) FROM `archive_interest_shares` WHERE `member_id`=?) AS `references`', Array(10).fill(memberId));
      if (Number(counts.references) > 0) { await conn.execute('UPDATE `members` SET `is_demo`=0 WHERE `id`=?', [memberId]); retained.members++; }
      else removed.members += await deleteByIds(conn, 'members', 'id', [memberId]);
    }
    await conn.execute("DELETE FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind` IN ('contribution','tranche','repayment')", [DEMO_BATCH]);
    for (const loanId of byKind.loan) {
      const [rows] = await conn.execute('SELECT `id` FROM `loans` WHERE `id`=?', [loanId]);
      if (!rows.length) await conn.execute("DELETE FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`='loan' AND `record_id`=?", [DEMO_BATCH, loanId]);
    }
    for (const memberId of byKind.member) {
      const [rows] = await conn.execute('SELECT `id` FROM `members` WHERE `id`=?', [memberId]);
      if (!rows.length) await conn.execute("DELETE FROM `demo_data_records` WHERE `batch_key`=? AND `record_kind`='member' AND `record_id`=?", [DEMO_BATCH, memberId]);
    }
    delete removed._audit; delete removed._archiveRepayments; delete removed._archiveTranches; delete removed._archiveLoans; delete removed._archiveContributions; delete removed._corrections; delete removed._guards;
    await conn.commit();
    return { removed, retained };
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}

module.exports = { DEMO_BATCH, PEOPLE, LOANS, isSystemOwner, requireSystemOwner, ensureDemoDataSchema, loadDemoData, resetDemoData };
