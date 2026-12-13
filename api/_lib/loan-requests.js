let schemaReady;

async function ensureLoanRequestSchema(pool) {
  if (!schemaReady) schemaReady = (async () => {
    await pool.execute(`CREATE TABLE IF NOT EXISTS \`loan_requests\` (
      \`id\` VARCHAR(64) NOT NULL, \`requester_id\` VARCHAR(64) NOT NULL,
      \`requester_member_id\` VARCHAR(64) NOT NULL,
      \`requester_role\` ENUM('owner','admin','assistant','member') NOT NULL,
      \`request_type\` ENUM('LOAN','TOP_UP') NOT NULL, \`target_loan_id\` VARCHAR(64) NULL,
      \`amount\` DECIMAL(12,2) NOT NULL, \`requested_start_date\` DATE NOT NULL,
      \`request_note\` VARCHAR(500) NOT NULL DEFAULT '',
      \`status\` ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
      \`admin_or_assistant_approved_by\` VARCHAR(64) NULL,
      \`admin_or_assistant_approver_role\` ENUM('owner','admin','assistant') NULL,
      \`admin_or_assistant_approved_at\` TIMESTAMP NULL DEFAULT NULL,
      \`member_approved_by\` VARCHAR(64) NULL, \`member_approver_role\` ENUM('member') NULL,
      \`member_approved_at\` TIMESTAMP NULL DEFAULT NULL,
      \`rejected_by\` VARCHAR(64) NULL, \`rejected_role\` ENUM('owner','admin','assistant') NULL,
      \`rejection_note\` VARCHAR(500) NULL, \`rejected_at\` TIMESTAMP NULL DEFAULT NULL,
      \`loan_id\` VARCHAR(64) NULL, \`approved_at\` TIMESTAMP NULL DEFAULT NULL,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`), KEY \`idx_loan_requests_status_date\` (\`status\`,\`created_at\`),
      KEY \`idx_loan_requests_requester\` (\`requester_member_id\`,\`status\`,\`created_at\`),
      KEY \`idx_loan_requests_target_loan\` (\`target_loan_id\`,\`status\`),
      CONSTRAINT \`chk_loan_requests_amount\` CHECK (\`amount\`>0),
      CONSTRAINT \`chk_loan_requests_topup_loan\` CHECK ((\`request_type\`='LOAN' AND \`target_loan_id\` IS NULL) OR (\`request_type\`='TOP_UP' AND \`target_loan_id\` IS NOT NULL)),
      CONSTRAINT \`fk_loan_requests_requester\` FOREIGN KEY (\`requester_id\`) REFERENCES \`app_users\`(\`id\`),
      CONSTRAINT \`fk_loan_requests_member\` FOREIGN KEY (\`requester_member_id\`) REFERENCES \`members\`(\`id\`),
      CONSTRAINT \`fk_loan_requests_admin_approver\` FOREIGN KEY (\`admin_or_assistant_approved_by\`) REFERENCES \`app_users\`(\`id\`),
      CONSTRAINT \`fk_loan_requests_member_approver\` FOREIGN KEY (\`member_approved_by\`) REFERENCES \`app_users\`(\`id\`),
      CONSTRAINT \`fk_loan_requests_rejector\` FOREIGN KEY (\`rejected_by\`) REFERENCES \`app_users\`(\`id\`)
    ) ENGINE=InnoDB`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS \`loan_request_approvals\` (
      \`id\` VARCHAR(64) NOT NULL, \`request_id\` VARCHAR(64) NOT NULL,
      \`approval_type\` ENUM('LEADERSHIP','MEMBER','REJECTION') NOT NULL,
      \`decision\` ENUM('APPROVED','REJECTED') NOT NULL,
      \`actor_id\` VARCHAR(64) NOT NULL,
      \`actor_role\` ENUM('owner','admin','assistant','member') NOT NULL,
      \`actor_name\` VARCHAR(160) NOT NULL, \`note\` VARCHAR(500) NOT NULL DEFAULT '',
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`), KEY \`idx_loan_request_approval_history\` (\`request_id\`,\`created_at\`),
      KEY \`idx_loan_request_approval_actor\` (\`actor_id\`,\`created_at\`),
      CONSTRAINT \`fk_loan_request_approval_request\` FOREIGN KEY (\`request_id\`) REFERENCES \`loan_requests\`(\`id\`),
      CONSTRAINT \`fk_loan_request_approval_actor\` FOREIGN KEY (\`actor_id\`) REFERENCES \`app_users\`(\`id\`)
    ) ENGINE=InnoDB`);
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

module.exports = { ensureLoanRequestSchema };
