-- Additive migration: patient archiving, year-based patient IDs, notification links.
-- Safe to run more than once. Adds columns, indexes and one table; changes no
-- existing data and renumbers no existing patient.
--
-- Run as an account that may ALTER (e.g. root), not br_dental_app:
--   C:\xampp\mysql\bin\mysql.exe -u root clinic < database\migrate-archive-patient-code-notification-links.sql

-- Task 2: archiving a patient keeps the row; these mark it archived.
ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `archived_at` datetime DEFAULT NULL COMMENT 'Non-null when the account is archived (deactivated); data is kept',
  ADD COLUMN IF NOT EXISTS `archived_by` int(10) unsigned DEFAULT NULL COMMENT 'Staff user who archived the account',
  ADD KEY IF NOT EXISTS `idx_users_archived` (`archived_at`);

-- Task 4: year + sequence patient ID for new accounts (e.g. 202601).
ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `patient_code` varchar(20) DEFAULT NULL COMMENT 'Year + yearly sequence, assigned to new patient accounts; never reused',
  ADD UNIQUE KEY IF NOT EXISTS `uniq_users_patient_code` (`patient_code`);

CREATE TABLE IF NOT EXISTS `patient_code_sequences` (
  `year` smallint(5) unsigned NOT NULL,
  `last_seq` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`year`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Task 3: what a notification points at, so a click can open that record.
ALTER TABLE `notifications`
  ADD COLUMN IF NOT EXISTS `link_type` varchar(30) DEFAULT NULL COMMENT 'appointment | record | followup | transaction',
  ADD COLUMN IF NOT EXISTS `link_id` int(10) unsigned DEFAULT NULL;
