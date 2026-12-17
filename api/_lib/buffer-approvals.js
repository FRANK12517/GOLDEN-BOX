'use strict';

const { db } = require('./db');

let schemaPromise;
function ensureBufferApprovalSchema(pool = db()) {
  if (!schemaPromise) schemaPromise = (async () => {
    await pool.execute("ALTER TABLE `financial_settings` ALTER COLUMN `buffer_value` SET DEFAULT 0.00");
    await pool.execute("INSERT IGNORE INTO `financial_settings` (`id`,`half_month_rate_pct`,`full_month_rate_pct`,`buffer_mode`,`buffer_value`,`january_reset_enabled`) VALUES (1,1.00,2.50,'pct',0.00,0)");
    await pool.execute(`CREATE TABLE IF NOT EXISTS \`buffer_approval_requests\` (
      \`id\` VARCHAR(64) NOT NULL, \`requested_by_user_id\` VARCHAR(64) NOT NULL,
      \`requested_by_role\` ENUM('owner','admin','assistant') NOT NULL, \`requested_by_name\` VARCHAR(160) NOT NULL,
      \`buffer_mode\` ENUM('pct','amt') NOT NULL, \`buffer_value\` DECIMAL(12,2) NOT NULL,
      \`calculation_base\` DECIMAL(12,2) NOT NULL, \`buffer_amount\` DECIMAL(12,2) NOT NULL,
      \`status\` ENUM('PENDING_APPROVAL','APPROVED_APPLIED','REJECTED') NOT NULL DEFAULT 'PENDING_APPROVAL',
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, \`approved_at\` TIMESTAMP NULL DEFAULT NULL, \`applied_at\` TIMESTAMP NULL DEFAULT NULL, \`rejected_at\` TIMESTAMP NULL DEFAULT NULL,
      PRIMARY KEY (\`id\`), KEY \`idx_buffer_approval_status_created\` (\`status\`,\`created_at\`),
      CONSTRAINT \`fk_buffer_request_actor\` FOREIGN KEY (\`requested_by_user_id\`) REFERENCES \`app_users\` (\`id\`),
      CONSTRAINT \`chk_buffer_request_amounts\` CHECK (\`calculation_base\`>=0 AND \`buffer_amount\`>=0)
    ) ENGINE=InnoDB`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS \`buffer_settlement_items\` (
      \`id\` VARCHAR(64) NOT NULL, \`request_id\` VARCHAR(64) NOT NULL, \`recipient_member_id\` VARCHAR(64) NULL,
      \`recipient_name\` VARCHAR(160) NOT NULL, \`account_number\` CHAR(13) NULL, \`amount\` DECIMAL(12,2) NOT NULL,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (\`id\`),
      KEY \`idx_buffer_settlement_request\` (\`request_id\`), KEY \`idx_buffer_settlement_member\` (\`recipient_member_id\`),
      CONSTRAINT \`fk_buffer_item_request\` FOREIGN KEY (\`request_id\`) REFERENCES \`buffer_approval_requests\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_buffer_item_member\` FOREIGN KEY (\`recipient_member_id\`) REFERENCES \`members\` (\`id\`) ON DELETE SET NULL,
      CONSTRAINT \`chk_buffer_item_amount\` CHECK (\`amount\`>=0)
    ) ENGINE=InnoDB`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS \`buffer_approval_decisions\` (
      \`id\` VARCHAR(64) NOT NULL, \`request_id\` VARCHAR(64) NOT NULL, \`rank_num\` TINYINT UNSIGNED NOT NULL,
      \`approver_member_id\` VARCHAR(64) NOT NULL, \`approver_user_id\` VARCHAR(64) NOT NULL, \`approver_name\` VARCHAR(160) NOT NULL,
      \`contribution_total\` DECIMAL(12,2) NOT NULL, \`decision\` ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
      \`decision_at\` TIMESTAMP NULL DEFAULT NULL, \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_buffer_approval_rank\` (\`request_id\`,\`rank_num\`), UNIQUE KEY \`uq_buffer_approval_member\` (\`request_id\`,\`approver_member_id\`),
      KEY \`idx_buffer_approval_actor\` (\`approver_user_id\`,\`decision\`),
      CONSTRAINT \`fk_buffer_decision_request\` FOREIGN KEY (\`request_id\`) REFERENCES \`buffer_approval_requests\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_buffer_decision_member\` FOREIGN KEY (\`approver_member_id\`) REFERENCES \`members\` (\`id\`),
      CONSTRAINT \`fk_buffer_decision_user\` FOREIGN KEY (\`approver_user_id\`) REFERENCES \`app_users\` (\`id\`),
      CONSTRAINT \`chk_buffer_approval_rank\` CHECK (\`rank_num\` BETWEEN 1 AND 3)
    ) ENGINE=InnoDB`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS \`buffer_ledger\` (
      \`id\` VARCHAR(64) NOT NULL, \`request_id\` VARCHAR(64) NOT NULL, \`calculation_base\` DECIMAL(12,2) NOT NULL,
      \`amount\` DECIMAL(12,2) NOT NULL, \`applied_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_buffer_ledger_request\` (\`request_id\`), KEY \`idx_buffer_ledger_applied_at\` (\`applied_at\`),
      CONSTRAINT \`fk_buffer_ledger_request\` FOREIGN KEY (\`request_id\`) REFERENCES \`buffer_approval_requests\` (\`id\`),
      CONSTRAINT \`chk_buffer_ledger_amount\` CHECK (\`calculation_base\`>=0 AND \`amount\`>=0)
    ) ENGINE=InnoDB`);
  })().catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}

module.exports = { ensureBufferApprovalSchema };
