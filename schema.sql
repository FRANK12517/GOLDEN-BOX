CREATE DATABASE IF NOT EXISTS `golden_box` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE `golden_box`;

CREATE TABLE IF NOT EXISTS members (
  id VARCHAR(64) NOT NULL,
  account_number CHAR(13) NOT NULL,
  full_name VARCHAR(160) NOT NULL,
  normalized_name VARCHAR(160) NOT NULL,
  staff_id VARCHAR(100) NOT NULL,
  phone VARCHAR(40) NOT NULL,
  next_of_kin VARCHAR(160) NOT NULL,
  role ENUM('admin','assistant','member') NOT NULL DEFAULT 'member',
  is_demo TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_members_account_number (account_number),
  UNIQUE KEY uq_members_staff_id (staff_id), UNIQUE KEY uq_members_normalized_name (normalized_name),
  KEY idx_members_name (full_name), KEY idx_members_role_active (role,is_active),
  CONSTRAINT chk_members_account_format CHECK (account_number REGEXP '^22011020[0-9]{5}$')
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_users (
  id VARCHAR(64) NOT NULL, member_id VARCHAR(64) NULL,
  display_name VARCHAR(160) NOT NULL, username VARCHAR(191) NOT NULL, staff_id VARCHAR(100) NULL,
  password_hash VARCHAR(255) NULL,
  role ENUM('owner','admin','assistant','member') NOT NULL,
  setup_required TINYINT(1) NOT NULL DEFAULT 1, is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_app_users_username (username),
  UNIQUE KEY uq_app_users_member (member_id), UNIQUE KEY uq_app_users_staff_id (staff_id), KEY idx_app_users_role_active (role,is_active),
  CONSTRAINT fk_app_users_member FOREIGN KEY (member_id) REFERENCES members(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `app_sessions` (
  `session_hash` CHAR(64) NOT NULL,
  `user_id` VARCHAR(64) NOT NULL,
  `member_id` VARCHAR(64) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_activity_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` TIMESTAMP NOT NULL,
  `revoked_at` TIMESTAMP NULL DEFAULT NULL,
  `logout_reason` VARCHAR(32) NULL,
  PRIMARY KEY (`session_hash`),
  KEY `idx_app_sessions_user_expiry` (`user_id`,`expires_at`),
  CONSTRAINT `fk_app_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `app_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_app_sessions_member` FOREIGN KEY (`member_id`) REFERENCES `members` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `session_autosaves` (
  `user_id` VARCHAR(64) NOT NULL,
  `member_id` VARCHAR(64) NULL,
  `active_view` VARCHAR(80) NOT NULL,
  `draft_state` JSON NOT NULL,
  `save_reason` ENUM('idle_warning','idle_logout','manual') NOT NULL DEFAULT 'manual',
  `saved_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  KEY `idx_session_autosaves_saved_at` (`saved_at`),
  CONSTRAINT `fk_session_autosaves_user` FOREIGN KEY (`user_id`) REFERENCES `app_users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_session_autosaves_member` FOREIGN KEY (`member_id`) REFERENCES `members` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

ALTER TABLE app_users ADD COLUMN IF NOT EXISTS staff_id VARCHAR(100) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_app_users_staff_id ON app_users(staff_id);

CREATE TABLE IF NOT EXISTS contributions (
  id VARCHAR(64) NOT NULL, member_id VARCHAR(64) NOT NULL,
  amount DECIMAL(12,2) NOT NULL, contribution_date DATE NOT NULL,
  contribution_mode ENUM('CASH','MOBILE_MONEY') NOT NULL DEFAULT 'CASH',
  momo_network ENUM('MTN','TELECEL') NULL, momo_phone VARCHAR(20) NULL, momo_transaction_id VARCHAR(120) NULL,
  archived_at TIMESTAMP NULL DEFAULT NULL,
  last_corrected_at TIMESTAMP NULL DEFAULT NULL, last_corrected_by_user_id VARCHAR(64) NULL,
  last_corrected_by_name VARCHAR(160) NULL, last_corrected_by_role ENUM('owner','admin','assistant') NULL,
  note VARCHAR(500) NOT NULL DEFAULT '', is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_by_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_contributions_member_date (member_id,contribution_date),
  KEY idx_contributions_date (contribution_date), KEY idx_contributions_archive_date (archived_at,contribution_date),
  CONSTRAINT chk_contributions_amount CHECK (amount>0),
  CONSTRAINT fk_contributions_member FOREIGN KEY (member_id) REFERENCES members(id),
  CONSTRAINT fk_contributions_user FOREIGN KEY (created_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS contribution_mode ENUM('CASH','MOBILE_MONEY') NOT NULL DEFAULT 'CASH';
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS momo_network ENUM('MTN','TELECEL') NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS momo_phone VARCHAR(20) NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS momo_transaction_id VARCHAR(120) NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP NULL DEFAULT NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS last_corrected_at TIMESTAMP NULL DEFAULT NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS last_corrected_by_user_id VARCHAR(64) NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS last_corrected_by_name VARCHAR(160) NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS last_corrected_by_role ENUM('owner','admin','assistant') NULL;

CREATE TABLE IF NOT EXISTS contribution_record_guards (
  contribution_id VARCHAR(64) NOT NULL,
  protected_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (contribution_id),
  CONSTRAINT fk_contribution_guard_record FOREIGN KEY (contribution_id) REFERENCES contributions(id) ON DELETE RESTRICT
) ENGINE=InnoDB;
INSERT IGNORE INTO contribution_record_guards(contribution_id) SELECT id FROM contributions;

CREATE TABLE IF NOT EXISTS contribution_corrections (
  id VARCHAR(64) NOT NULL, contribution_id VARCHAR(64) NOT NULL,
  previous_values JSON NOT NULL, corrected_values JSON NOT NULL,
  error_description VARCHAR(1000) NOT NULL, correction_type VARCHAR(80) NOT NULL,
  correction_note VARCHAR(1000) NOT NULL,
  actor_role ENUM('owner','admin','assistant') NOT NULL,
  actor_name VARCHAR(160) NOT NULL, actor_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_contribution_corrections_record (contribution_id,created_at),
  CONSTRAINT fk_contribution_corrections_record FOREIGN KEY (contribution_id) REFERENCES contributions(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loans (
  id VARCHAR(64) NOT NULL, member_id VARCHAR(64) NOT NULL,
  is_demo TINYINT(1) NOT NULL DEFAULT 0, created_by_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_loans_member_created (member_id,created_at),
  CONSTRAINT fk_loans_member FOREIGN KEY (member_id) REFERENCES members(id),
  CONSTRAINT fk_loans_user FOREIGN KEY (created_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loan_tranches (
  id VARCHAR(64) NOT NULL, loan_id VARCHAR(64) NOT NULL,
  amount DECIMAL(12,2) NOT NULL, start_date DATE NOT NULL,
  sequence_no INT UNSIGNED NOT NULL DEFAULT 1, is_demo TINYINT(1) NOT NULL DEFAULT 0,
  created_by_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), UNIQUE KEY uq_loan_tranches_sequence (loan_id,sequence_no),
  KEY idx_loan_tranches_date (start_date), CONSTRAINT chk_loan_tranches_amount CHECK (amount>0),
  CONSTRAINT fk_tranches_loan FOREIGN KEY (loan_id) REFERENCES loans(id),
  CONSTRAINT fk_tranches_user FOREIGN KEY (created_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS repayments (
  id VARCHAR(64) NOT NULL, loan_id VARCHAR(64) NOT NULL,
  amount DECIMAL(12,2) NOT NULL, repayment_date DATE NOT NULL,
  interest_portion DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  principal_portion DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  balance_after DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  is_demo TINYINT(1) NOT NULL DEFAULT 0, created_by_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_repayments_loan_date (loan_id,repayment_date),
  KEY idx_repayments_date (repayment_date), CONSTRAINT chk_repayments_amount CHECK (amount>0),
  CONSTRAINT fk_repayments_loan FOREIGN KEY (loan_id) REFERENCES loans(id),
  CONSTRAINT fk_repayments_user FOREIGN KEY (created_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;
ALTER TABLE repayments ADD COLUMN IF NOT EXISTS interest_portion DECIMAL(12,2) NOT NULL DEFAULT 0.00;
ALTER TABLE repayments ADD COLUMN IF NOT EXISTS principal_portion DECIMAL(12,2) NOT NULL DEFAULT 0.00;
ALTER TABLE repayments ADD COLUMN IF NOT EXISTS balance_after DECIMAL(12,2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS `demo_data_records` (
  `batch_key` VARCHAR(64) NOT NULL,
  `record_kind` ENUM('member','contribution','loan','tranche','repayment') NOT NULL,
  `record_id` VARCHAR(64) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`batch_key`,`record_kind`,`record_id`),
  KEY `idx_demo_data_records_kind` (`record_kind`,`record_id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loan_requests (
  id VARCHAR(64) NOT NULL,
  requester_id VARCHAR(64) NOT NULL,
  requester_member_id VARCHAR(64) NOT NULL,
  requester_role ENUM('owner','admin','assistant','member') NOT NULL,
  request_type ENUM('LOAN','TOP_UP') NOT NULL,
  target_loan_id VARCHAR(64) NULL,
  amount DECIMAL(12,2) NOT NULL,
  requested_start_date DATE NOT NULL,
  request_note VARCHAR(500) NOT NULL DEFAULT '',
  status ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  admin_or_assistant_approved_by VARCHAR(64) NULL,
  admin_or_assistant_approver_role ENUM('owner','admin','assistant') NULL,
  admin_or_assistant_approved_at TIMESTAMP NULL DEFAULT NULL,
  member_approved_by VARCHAR(64) NULL,
  member_approver_role ENUM('member') NULL,
  member_approved_at TIMESTAMP NULL DEFAULT NULL,
  rejected_by VARCHAR(64) NULL,
  rejected_role ENUM('owner','admin','assistant') NULL,
  rejection_note VARCHAR(500) NULL,
  rejected_at TIMESTAMP NULL DEFAULT NULL,
  loan_id VARCHAR(64) NULL,
  approved_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_loan_requests_status_date (status,created_at),
  KEY idx_loan_requests_requester (requester_member_id,status,created_at),
  KEY idx_loan_requests_target_loan (target_loan_id,status),
  CONSTRAINT chk_loan_requests_amount CHECK (amount>0),
  CONSTRAINT chk_loan_requests_topup_loan CHECK ((request_type='LOAN' AND target_loan_id IS NULL) OR (request_type='TOP_UP' AND target_loan_id IS NOT NULL)),
  CONSTRAINT fk_loan_requests_requester FOREIGN KEY (requester_id) REFERENCES app_users(id),
  CONSTRAINT fk_loan_requests_member FOREIGN KEY (requester_member_id) REFERENCES members(id),
  CONSTRAINT fk_loan_requests_admin_approver FOREIGN KEY (admin_or_assistant_approved_by) REFERENCES app_users(id),
  CONSTRAINT fk_loan_requests_member_approver FOREIGN KEY (member_approved_by) REFERENCES app_users(id),
  CONSTRAINT fk_loan_requests_rejector FOREIGN KEY (rejected_by) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS loan_request_approvals (
  id VARCHAR(64) NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  approval_type ENUM('LEADERSHIP','MEMBER','REJECTION') NOT NULL,
  decision ENUM('APPROVED','REJECTED') NOT NULL,
  actor_id VARCHAR(64) NOT NULL,
  actor_role ENUM('owner','admin','assistant','member') NOT NULL,
  actor_name VARCHAR(160) NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_loan_request_approval_history (request_id,created_at),
  KEY idx_loan_request_approval_actor (actor_id,created_at),
  CONSTRAINT fk_loan_request_approval_request FOREIGN KEY (request_id) REFERENCES loan_requests(id),
  CONSTRAINT fk_loan_request_approval_actor FOREIGN KEY (actor_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS financial_settings (
  id TINYINT UNSIGNED NOT NULL,
  half_month_rate_pct DECIMAL(12,2) NOT NULL DEFAULT 1.00,
  full_month_rate_pct DECIMAL(12,2) NOT NULL DEFAULT 2.50,
  buffer_mode ENUM('pct','amt') NOT NULL DEFAULT 'pct',
  buffer_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  january_reset_enabled TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), CONSTRAINT chk_financial_settings_singleton CHECK (id=1),
  CONSTRAINT chk_interest_rates CHECK (half_month_rate_pct>=0 AND full_month_rate_pct>=0),
  CONSTRAINT chk_buffer_value CHECK (buffer_value>=0)
) ENGINE=InnoDB;
ALTER TABLE financial_settings ALTER COLUMN buffer_value SET DEFAULT 0.00;
INSERT IGNORE INTO financial_settings(id,half_month_rate_pct,full_month_rate_pct,buffer_mode,buffer_value,january_reset_enabled)
VALUES (1,1.00,2.50,'pct',0.00,0);

CREATE TABLE IF NOT EXISTS `buffer_approval_requests` (
  `id` VARCHAR(64) NOT NULL,
  `requested_by_user_id` VARCHAR(64) NOT NULL,
  `requested_by_role` ENUM('owner','admin','assistant') NOT NULL,
  `requested_by_name` VARCHAR(160) NOT NULL,
  `buffer_mode` ENUM('pct','amt') NOT NULL,
  `buffer_value` DECIMAL(12,2) NOT NULL,
  `calculation_base` DECIMAL(12,2) NOT NULL,
  `buffer_amount` DECIMAL(12,2) NOT NULL,
  `status` ENUM('PENDING_APPROVAL','APPROVED_APPLIED','REJECTED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `approved_at` TIMESTAMP NULL DEFAULT NULL,
  `applied_at` TIMESTAMP NULL DEFAULT NULL,
  `rejected_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_buffer_approval_status_created` (`status`,`created_at`),
  CONSTRAINT `fk_buffer_request_actor` FOREIGN KEY (`requested_by_user_id`) REFERENCES `app_users` (`id`),
  CONSTRAINT `chk_buffer_request_amounts` CHECK (`calculation_base`>=0 AND `buffer_amount`>=0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `buffer_settlement_items` (
  `id` VARCHAR(64) NOT NULL,
  `request_id` VARCHAR(64) NOT NULL,
  `recipient_member_id` VARCHAR(64) NULL,
  `recipient_name` VARCHAR(160) NOT NULL,
  `account_number` CHAR(13) NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_buffer_settlement_request` (`request_id`),
  KEY `idx_buffer_settlement_member` (`recipient_member_id`),
  CONSTRAINT `fk_buffer_item_request` FOREIGN KEY (`request_id`) REFERENCES `buffer_approval_requests` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_buffer_item_member` FOREIGN KEY (`recipient_member_id`) REFERENCES `members` (`id`) ON DELETE SET NULL,
  CONSTRAINT `chk_buffer_item_amount` CHECK (`amount`>=0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `buffer_approval_decisions` (
  `id` VARCHAR(64) NOT NULL,
  `request_id` VARCHAR(64) NOT NULL,
  `rank_num` TINYINT UNSIGNED NOT NULL,
  `approver_member_id` VARCHAR(64) NOT NULL,
  `approver_user_id` VARCHAR(64) NOT NULL,
  `approver_name` VARCHAR(160) NOT NULL,
  `contribution_total` DECIMAL(12,2) NOT NULL,
  `decision` ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  `decision_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_buffer_approval_rank` (`request_id`,`rank_num`),
  UNIQUE KEY `uq_buffer_approval_member` (`request_id`,`approver_member_id`),
  KEY `idx_buffer_approval_actor` (`approver_user_id`,`decision`),
  CONSTRAINT `fk_buffer_decision_request` FOREIGN KEY (`request_id`) REFERENCES `buffer_approval_requests` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_buffer_decision_member` FOREIGN KEY (`approver_member_id`) REFERENCES `members` (`id`),
  CONSTRAINT `fk_buffer_decision_user` FOREIGN KEY (`approver_user_id`) REFERENCES `app_users` (`id`),
  CONSTRAINT `chk_buffer_approval_rank` CHECK (`rank_num` BETWEEN 1 AND 3)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `buffer_ledger` (
  `id` VARCHAR(64) NOT NULL,
  `request_id` VARCHAR(64) NOT NULL,
  `calculation_base` DECIMAL(12,2) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_buffer_ledger_request` (`request_id`),
  KEY `idx_buffer_ledger_applied_at` (`applied_at`),
  CONSTRAINT `fk_buffer_ledger_request` FOREIGN KEY (`request_id`) REFERENCES `buffer_approval_requests` (`id`),
  CONSTRAINT `chk_buffer_ledger_amount` CHECK (`calculation_base`>=0 AND `amount`>=0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `monthly_financial_summaries` (
  `period_key` CHAR(7) NOT NULL,
  `year_num` SMALLINT UNSIGNED NOT NULL,
  `month_num` TINYINT UNSIGNED NOT NULL,
  `scope_type` ENUM('GROUP','MEMBER') NOT NULL,
  `scope_id` VARCHAR(64) NOT NULL DEFAULT '',
  `contributions` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `loans_issued` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `loan_topups` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `loan_payments_received` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `loan_interest_received` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `buffer_context` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `net_cashflow` DECIMAL(16,2) NOT NULL DEFAULT 0.00,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`period_key`,`scope_type`,`scope_id`),
  KEY `idx_monthly_financial_period` (`period_key`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(100) NOT NULL, setting_value JSON NOT NULL,
  updated_by_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (setting_key), CONSTRAINT fk_settings_user FOREIGN KEY (updated_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS leadership_assignments (
  role_type ENUM('administrator','assistant_administrator') NOT NULL,
  app_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (role_type),
  UNIQUE KEY uq_leadership_user (app_user_id),
  CONSTRAINT fk_leadership_user FOREIGN KEY (app_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_profile (
  id TINYINT UNSIGNED NOT NULL, app_name VARCHAR(160) NOT NULL,
  app_version VARCHAR(80) NOT NULL, description TEXT NOT NULL, features JSON NOT NULL,
  developer_name VARCHAR(160) NOT NULL, developer_title VARCHAR(160) NOT NULL,
  developer_organization VARCHAR(255) NOT NULL, developer_phone VARCHAR(40) NOT NULL DEFAULT '',
  developer_phone2 VARCHAR(40) NOT NULL DEFAULT '', developer_website VARCHAR(500) NOT NULL DEFAULT '',
  acknowledgements JSON NOT NULL, closing_motto VARCHAR(500) NOT NULL DEFAULT '', updated_by_user_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), CONSTRAINT chk_profile_singleton CHECK (id=1),
  CONSTRAINT fk_profile_user FOREIGN KEY (updated_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;
ALTER TABLE app_profile MODIFY COLUMN developer_title VARCHAR(500) NOT NULL;

CREATE TABLE IF NOT EXISTS year_archives (
  id VARCHAR(64) NOT NULL, label VARCHAR(160) NOT NULL, closed_at TIMESTAMP NOT NULL,
  closed_by_user_id VARCHAR(64) NULL, closed_by_name VARCHAR(160) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_archives_closed_at (closed_at),
  CONSTRAINT fk_archives_user FOREIGN KEY (closed_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS archive_contributions (
  id VARCHAR(64) NOT NULL, archive_id VARCHAR(64) NOT NULL, original_contribution_id VARCHAR(64) NULL,
  member_id VARCHAR(64) NOT NULL, amount DECIMAL(12,2) NOT NULL, contribution_date DATE NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '', contribution_mode ENUM('CASH','MOBILE_MONEY') NOT NULL DEFAULT 'CASH',
  momo_network ENUM('MTN','TELECEL') NULL, momo_phone VARCHAR(20) NULL, momo_transaction_id VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_archive_contributions (archive_id,member_id),
  CONSTRAINT fk_archive_contrib_archive FOREIGN KEY (archive_id) REFERENCES year_archives(id),
  CONSTRAINT fk_archive_contrib_member FOREIGN KEY (member_id) REFERENCES members(id)
) ENGINE=InnoDB;
ALTER TABLE archive_contributions ADD COLUMN IF NOT EXISTS contribution_mode ENUM('CASH','MOBILE_MONEY') NOT NULL DEFAULT 'CASH';
ALTER TABLE archive_contributions ADD COLUMN IF NOT EXISTS momo_network ENUM('MTN','TELECEL') NULL;
ALTER TABLE archive_contributions ADD COLUMN IF NOT EXISTS momo_phone VARCHAR(20) NULL;
ALTER TABLE archive_contributions ADD COLUMN IF NOT EXISTS momo_transaction_id VARCHAR(120) NULL;

CREATE TABLE IF NOT EXISTS archive_loans (
  id VARCHAR(64) NOT NULL, archive_id VARCHAR(64) NOT NULL, original_loan_id VARCHAR(64) NULL,
  member_id VARCHAR(64) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_archive_loans (archive_id,member_id),
  CONSTRAINT fk_archive_loan_archive FOREIGN KEY (archive_id) REFERENCES year_archives(id),
  CONSTRAINT fk_archive_loan_member FOREIGN KEY (member_id) REFERENCES members(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS archive_loan_tranches (
  id VARCHAR(64) NOT NULL, archive_loan_id VARCHAR(64) NOT NULL, amount DECIMAL(12,2) NOT NULL,
  start_date DATE NOT NULL, sequence_no INT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_archive_tranches_loan (archive_loan_id),
  CONSTRAINT fk_archive_tranches_loan FOREIGN KEY (archive_loan_id) REFERENCES archive_loans(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS archive_repayments (
  id VARCHAR(64) NOT NULL, archive_loan_id VARCHAR(64) NOT NULL, amount DECIMAL(12,2) NOT NULL,
  repayment_date DATE NOT NULL, interest_portion DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_archive_repayments (archive_loan_id,repayment_date),
  CONSTRAINT fk_archive_repayments_loan FOREIGN KEY (archive_loan_id) REFERENCES archive_loans(id)
) ENGINE=InnoDB;
ALTER TABLE archive_repayments ADD COLUMN IF NOT EXISTS interest_portion DECIMAL(12,2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS archive_interest_shares (
  archive_id VARCHAR(64) NOT NULL, member_id VARCHAR(64) NOT NULL, amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (archive_id,member_id),
  CONSTRAINT fk_archive_shares_archive FOREIGN KEY (archive_id) REFERENCES year_archives(id),
  CONSTRAINT fk_archive_shares_member FOREIGN KEY (member_id) REFERENCES members(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS deleted_records (
  id VARCHAR(64) NOT NULL,
  record_type ENUM('contribution','repayment','loan_tranche') NOT NULL,
  original_record_id VARCHAR(64) NOT NULL, loan_id VARCHAR(64) NULL, member_id VARCHAR(64) NOT NULL,
  record_snapshot JSON NOT NULL, description VARCHAR(500) NOT NULL,
  deleted_by_user_id VARCHAR(64) NULL, deleted_by_name VARCHAR(160) NOT NULL,
  deleted_by_role ENUM('owner','admin','assistant','member') NOT NULL,
  deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, restored_at TIMESTAMP NULL DEFAULT NULL,
  restored_by_user_id VARCHAR(64) NULL, restored_by_name VARCHAR(160) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_deleted_status_date (restored_at,deleted_at), KEY idx_deleted_member (member_id),
  CONSTRAINT fk_deleted_member FOREIGN KEY (member_id) REFERENCES members(id),
  CONSTRAINT fk_deleted_user FOREIGN KEY (deleted_by_user_id) REFERENCES app_users(id),
  CONSTRAINT fk_restored_user FOREIGN KEY (restored_by_user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS system_counters (
  counter_key VARCHAR(100) NOT NULL, counter_value BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (counter_key)
) ENGINE=InnoDB;

INSERT IGNORE INTO app_users(id,member_id,display_name,username,password_hash,role,setup_required,is_active)
VALUES ('owner',NULL,'FRANK ABBAN','owner',NULL,'owner',1,1);
UPDATE app_users SET display_name='FRANK ABBAN',staff_id='867615' WHERE id='owner';
INSERT IGNORE INTO leadership_assignments(role_type,app_user_id)
SELECT 'administrator',JSON_UNQUOTE(setting_value) FROM app_settings
WHERE setting_key='administrator_user_id' AND JSON_TYPE(setting_value)='STRING'
  AND EXISTS (SELECT 1 FROM app_users AS u LEFT JOIN members AS m ON m.id=u.member_id
              WHERE u.id=JSON_UNQUOTE(app_settings.setting_value) AND u.is_active=1
                AND (u.id='owner' OR (u.member_id IS NOT NULL AND m.is_active=1)));
INSERT IGNORE INTO leadership_assignments(role_type,app_user_id)
SELECT 'assistant_administrator',JSON_UNQUOTE(setting_value) FROM app_settings
WHERE setting_key='assistant_administrator_user_id' AND JSON_TYPE(setting_value)='STRING'
  AND EXISTS (SELECT 1 FROM app_users AS u JOIN members AS m ON m.id=u.member_id
              WHERE u.id=JSON_UNQUOTE(app_settings.setting_value) AND u.is_active=1 AND m.is_active=1);
INSERT IGNORE INTO leadership_assignments(role_type,app_user_id) VALUES
 ('administrator','owner'),('assistant_administrator',NULL);
UPDATE leadership_assignments AS la
LEFT JOIN app_users AS u ON u.id=la.app_user_id
LEFT JOIN members AS m ON m.id=u.member_id
SET la.app_user_id='owner'
WHERE la.role_type='administrator'
  AND (u.id IS NULL OR u.is_active<>1 OR (u.id<>'owner' AND (u.member_id IS NULL OR m.is_active<>1)));
UPDATE leadership_assignments AS la
LEFT JOIN app_users AS u ON u.id=la.app_user_id
LEFT JOIN members AS m ON m.id=u.member_id
SET la.app_user_id=NULL
WHERE la.role_type='assistant_administrator'
  AND la.app_user_id IS NOT NULL
  AND (u.id IS NULL OR u.is_active<>1 OR u.member_id IS NULL OR m.is_active<>1);
UPDATE app_users
SET role=CASE
  WHEN id=(SELECT app_user_id FROM leadership_assignments WHERE role_type='administrator') THEN CASE WHEN id='owner' THEN 'owner' ELSE 'admin' END
  WHEN id=(SELECT app_user_id FROM leadership_assignments WHERE role_type='assistant_administrator') THEN 'assistant'
  ELSE 'member'
END
WHERE role IN ('owner','admin','assistant')
   OR id IN (SELECT app_user_id FROM leadership_assignments WHERE app_user_id IS NOT NULL);
UPDATE members AS m LEFT JOIN app_users AS u ON u.member_id=m.id
SET m.role=CASE WHEN u.role IN ('admin','assistant') THEN u.role ELSE 'member' END;
INSERT IGNORE INTO app_settings(setting_key,setting_value) VALUES
 ('theme',CAST('"system"' AS JSON)),
 ('session_pin_hash',CAST('""' AS JSON)),('currency',CAST('"GHS"' AS JSON)),
 ('administrator_user_id',CAST('"owner"' AS JSON)),
 ('assistant_administrator_user_id',CAST('null' AS JSON));
INSERT IGNORE INTO system_counters(counter_key,counter_value) VALUES ('account_number_lock',0);

CREATE TABLE IF NOT EXISTS role_change_audit (
  id VARCHAR(64) NOT NULL,
  role_type ENUM('administrator','assistant_administrator') NOT NULL,
  role_changed ENUM('admin','assistant') NOT NULL,
  previous_holder_id VARCHAR(64) NULL,
  previous_holder VARCHAR(320) NOT NULL,
  new_holder_id VARCHAR(64) NOT NULL,
  new_holder VARCHAR(320) NOT NULL,
  changed_by_user_id VARCHAR(64) NOT NULL,
  changed_by VARCHAR(160) NOT NULL,
  previous_member_id VARCHAR(64) NULL,
  previous_name VARCHAR(160) NOT NULL DEFAULT 'Unassigned',
  new_member_id VARCHAR(64) NOT NULL,
  new_name VARCHAR(160) NOT NULL,
  changed_by_id VARCHAR(64) NOT NULL,
  changed_by_name VARCHAR(160) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_role_change_audit_role_time (role_changed,changed_at),
  KEY idx_role_change_audit_actor_time (changed_by_user_id,changed_at)
) ENGINE=InnoDB;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS previous_member_id VARCHAR(64) NULL;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS role_type ENUM('administrator','assistant_administrator') NULL;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS previous_name VARCHAR(160) NOT NULL DEFAULT 'Unassigned';
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS new_member_id VARCHAR(64) NULL;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS new_name VARCHAR(160) NULL;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS changed_by_id VARCHAR(64) NULL;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS changed_by_name VARCHAR(160) NULL;
ALTER TABLE role_change_audit ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
INSERT INTO app_profile(id,app_name,app_version,description,features,developer_name,developer_title,developer_organization,developer_phone,developer_phone2,developer_website,acknowledgements,closing_motto)
VALUES (1,'Golden Box','Version 3.0 (Web Edition)',
 'Golden Box helps groups manage member savings and contributions, track loans and repayments, share interest fairly, calculate member take-home amounts, maintain a correction audit trail, and prepare reports and statements.',
 JSON_ARRAY('Unlimited member capacity with no fixed roster cap','Member registration with full name, staff ID, phone number, and next of kin','Contributions with notes, search, and a running total per member','Unified loan top-ups where each portion keeps its own start date and rate schedule under one loan','Date-tiered interest: half-month rate for loans taken 1st–15th and full-month rate after, both adjustable in Settings','Automatic repayment allocation split into interest first, then principal','Monthly break points with the buffer deducted before interest is shared','Proportional interest distribution based on each member’s contributions','Built-in insights with analytics, suggestions, and forecasts generated from the group’s records','Customization and security controls including themes, PIN lock, January reset (off by default), demo data, and backup','Instant live updates across every screen as soon as an entry is saved'),
 'FRANKIT CONSULT','We provide reliable IT and financial solutions for groups and organisations. From systems and support to financial tools and strategy, we help organisations run efficiently, make better decisions, and build for long-term success.','Frank Abban','0241911273','0207530771','',JSON_ARRAY('Almighty God, for the grace, strength and wisdom that guided this work','Dr. Gabriel Annan, Lecturer, University of Cape Coast, for his mentorship and commitment to excellence','Rev. Ebenezer Asibu Dadzie, for spiritual guidance, encouragement and prayer through difficult moments','Nana Stephen Acquah, Headteacher of Dunkwa-Abontsen D/A Basic School, for his words of encouragement, acceptance, and support in the face of rejection—God bless you, Nana','Mama Ernestina Hagan of Ekumfi Essuehyia, for her exceptional motherly love, care, kindness, support and compassion shown to my family since I came to the community (God bless you, Mama Ernestina)','The members and colleagues who tested the app and encouraged its development','My wife and children, for their patience and steady support'), '"I can do all things through Christ which strengtheneth me." Philippians 4:13')
ON DUPLICATE KEY UPDATE app_name=VALUES(app_name),app_version=VALUES(app_version),description=VALUES(description),features=VALUES(features),developer_name=VALUES(developer_name),developer_title=VALUES(developer_title),developer_organization=VALUES(developer_organization),developer_phone=VALUES(developer_phone),developer_phone2=VALUES(developer_phone2),developer_website=VALUES(developer_website),acknowledgements=VALUES(acknowledgements),closing_motto=VALUES(closing_motto);
