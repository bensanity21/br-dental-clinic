-- For shared hosting (InfinityFree and similar). Made by tools/make-hosting-sql.php.
-- In phpMyAdmin, click your new EMPTY database first, then Import this file.
-- Never import it over a database you want to keep: it replaces the tables.
--
-- ============================================================
-- BR Dental Clinic - Complete Database Schema
-- Import this one file for a fresh install: it matches the code.
--
-- NO PASSWORDS ARE INCLUDED IN THIS FILE.
--
-- Every seeded account starts in a "no usable password" state, so importing
-- this file never creates an account anyone can sign in to. Set a real
-- password for each account once, using either:
--
--   php database/set-password.php                  (command line, recommended)
--   setup.html                                     (browser, fresh install only)
--
-- The browser setup page stops working permanently as soon as one
-- administrator has a usable password, so it cannot be used to take over a
-- live site.
--
-- SEEDED ACCOUNTS
--   admin@brdental.com    Super Admin   (the only privileged account)
--
-- Login roles: patient, super-admin and secretary. Clinic dentists are directory rows
-- in `dentists` (booking / availability) — they do not sign in.
--
-- Patient accounts create themselves through public sign-up.
-- Dentists are added by the Super Admin from Availability → Add dentist.
-- ============================================================


/*M!999999\- enable the sandbox mode */ 

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;
DROP TABLE IF EXISTS `activity_logs`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `admin_ip_allowlist` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `ip_address` varchar(64) NOT NULL COMMENT 'Single address or CIDR block, e.g. 203.0.113.7 or 203.0.113.0/24',
  `label` varchar(100) DEFAULT NULL COMMENT 'Who or where this entry is for',
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_admin_ip` (`ip_address`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `activity_logs`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `activity_logs` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned DEFAULT NULL,
  `user_name` varchar(100) NOT NULL DEFAULT '',
  `user_role` varchar(30) NOT NULL DEFAULT '',
  `action` varchar(60) NOT NULL,
  `entity` varchar(40) NOT NULL DEFAULT '',
  `entity_id` int(10) unsigned DEFAULT NULL,
  `description` varchar(255) NOT NULL DEFAULT '',
  `details` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(`details`)),
  `ip_address` varchar(45) NOT NULL DEFAULT '',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_activity_created` (`created_at`),
  KEY `idx_activity_user` (`user_id`),
  KEY `idx_activity_action` (`action`),
  KEY `idx_activity_entity` (`entity`,`entity_id`),
  CONSTRAINT `fk_activity_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=26 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `appointments`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `appointments` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `patient_id` int(10) unsigned NOT NULL,
  `service_id` int(10) unsigned NOT NULL,
  `dentist_id` int(10) unsigned NOT NULL,
  `appointment_date` date NOT NULL,
  `time_slot` varchar(50) NOT NULL,
  `notes` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...) or legacy plaintext',
  `visit_type` varchar(80) DEFAULT NULL COMMENT 'Optional orthodontic/follow-up visit label',
  `source_record_id` int(10) unsigned DEFAULT NULL COMMENT 'Dental record that scheduled this follow-up; kept without FK to avoid the appointment/record cycle',
  `source_appointment_id` int(10) unsigned DEFAULT NULL COMMENT 'Earlier appointment this follow-up continues',
  `followup_sequence` smallint(5) unsigned DEFAULT NULL,
  `followup_request_key` char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL COMMENT 'Idempotency key for staff-created follow-up series',
  `status` enum('Pending','Approved','Completed','Cancelled','Rescheduled','No-show') NOT NULL DEFAULT 'Pending',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `slot_key` varchar(120) GENERATED ALWAYS AS (case when `status` in ('Pending','Approved','Rescheduled','Completed') then concat(`dentist_id`,'|',`appointment_date`,'|',`time_slot`) else NULL end) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_appointments_active_slot` (`slot_key`),
  UNIQUE KEY `uq_appointments_record_followup` (`source_record_id`,`followup_sequence`),
  UNIQUE KEY `uq_appointments_followup_request` (`followup_request_key`,`followup_sequence`),
  KEY `fk_appointments_service` (`service_id`),
  KEY `idx_appt_date_status` (`appointment_date`,`status`),
  KEY `idx_appt_dentist_date` (`dentist_id`,`appointment_date`),
  KEY `idx_appt_patient_date` (`patient_id`,`appointment_date`),
  CONSTRAINT `fk_appointments_dentist` FOREIGN KEY (`dentist_id`) REFERENCES `dentists` (`id`),
  CONSTRAINT `fk_appointments_patient` FOREIGN KEY (`patient_id`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_appointments_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=21 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `archives`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `archives` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `original_table` varchar(100) NOT NULL,
  `record_id` int(10) unsigned NOT NULL,
  `record_data` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`record_data`)),
  `deleted_by` int(10) unsigned DEFAULT NULL,
  `deleted_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_original_table` (`original_table`),
  KEY `idx_record_id` (`record_id`),
  KEY `fk_archives_deleted_by` (`deleted_by`),
  CONSTRAINT `fk_archives_deleted_by` FOREIGN KEY (`deleted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=14 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `clinic_schedules`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `clinic_schedules` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `operating_days` varchar(100) NOT NULL,
  `operating_hours` varchar(100) NOT NULL,
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `clinic_settings`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `clinic_settings` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `clinic_name` varchar(150) NOT NULL,
  `phone_number` varchar(20) NOT NULL,
  `address` text NOT NULL,
  `operating_days` varchar(100) NOT NULL DEFAULT 'Mon-Sat',
  `operating_hours` varchar(100) NOT NULL DEFAULT '8:00 AM - 5:00 PM',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `dental_records`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `dental_records` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appointment_id` int(10) unsigned DEFAULT NULL,
  `patient_id` int(10) unsigned DEFAULT NULL,
  `patient_name` varchar(255) DEFAULT NULL,
  `dentist_id` int(10) unsigned NOT NULL,
  `treatment_procedure` varchar(255) NOT NULL,
  `visit_type` varchar(80) DEFAULT NULL COMMENT 'Optional orthodontic/follow-up visit label',
  `clinical_notes` text DEFAULT NULL,
  `medical_history` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `dental_history` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `allergies` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `current_medications` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `examination_findings` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `treatment_plan` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `procedures_performed` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `prescribed_medication` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `follow_up_recommendations` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `request_key` char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL COMMENT 'Unique client idempotency key for record and follow-up creation',
  `chief_complaint` varchar(255) DEFAULT NULL,
  `diagnosis` varchar(255) DEFAULT NULL,
  `teeth_treated` varchar(100) DEFAULT NULL,
  `tooth_surfaces` varchar(100) DEFAULT NULL,
  `materials_used` varchar(255) DEFAULT NULL,
  `anesthesia_used` varchar(255) DEFAULT NULL,
  `follow_up_date` date DEFAULT NULL,
  `record_date` date NOT NULL,
  `record_time` time DEFAULT NULL,
  `patient_contact` varchar(255) DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...) or legacy plain text',
  `patient_contact_index` char(64) DEFAULT NULL COMMENT 'HMAC-SHA256 blind index for patient_contact; matching only',
  `status` enum('In Progress','Completed') NOT NULL DEFAULT 'In Progress',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_dental_records_appointment` (`appointment_id`),
  UNIQUE KEY `uq_dental_records_request_key` (`request_key`),
  KEY `fk_dental_records_dentist` (`dentist_id`),
  KEY `idx_records_patient_date` (`patient_id`,`record_date`),
  KEY `idx_records_contact_index` (`patient_contact_index`),
  CONSTRAINT `fk_dental_records_appointment` FOREIGN KEY (`appointment_id`) REFERENCES `appointments` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_dental_records_dentist` FOREIGN KEY (`dentist_id`) REFERENCES `dentists` (`id`),
  CONSTRAINT `fk_dental_records_patient` FOREIGN KEY (`patient_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=8 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `dentist_availability`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `dentist_availability` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `dentist_id` int(10) unsigned NOT NULL,
  `weekday` tinyint(3) unsigned NOT NULL,
  `start_minute` smallint(5) unsigned NOT NULL,
  `end_minute` smallint(5) unsigned NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_dentist_weekday` (`dentist_id`,`weekday`),
  CONSTRAINT `fk_availability_dentist` FOREIGN KEY (`dentist_id`) REFERENCES `dentists` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_weekday` CHECK (`weekday` between 1 and 7),
  CONSTRAINT `chk_minutes` CHECK (`end_minute` > `start_minute`)
) ENGINE=InnoDB AUTO_INCREMENT=41 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `dentist_days_off`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `dentist_days_off` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `dentist_id` int(10) unsigned NOT NULL,
  `off_date` date NOT NULL,
  `reason` varchar(150) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_dentist_day_off` (`dentist_id`,`off_date`),
  KEY `idx_days_off_date` (`off_date`),
  CONSTRAINT `fk_days_off_dentist` FOREIGN KEY (`dentist_id`) REFERENCES `dentists` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `dentists`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `dentists` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned DEFAULT NULL,
  `has_custom_schedule` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=use clinic hours until first save; 1=explicit weekly schedule (may be empty=all days off)',
  `full_name` varchar(100) NOT NULL,
  `specialization` varchar(100) DEFAULT NULL,
  `phone_number` varchar(255) DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  PRIMARY KEY (`id`),
  KEY `fk_dentists_user` (`user_id`),
  CONSTRAINT `fk_dentists_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB AUTO_INCREMENT=3 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `follow_up_tasks` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `patient_id` int(10) unsigned DEFAULT NULL,
  `appointment_id` int(10) unsigned DEFAULT NULL,
  `title` varchar(150) NOT NULL,
  `notes` text DEFAULT NULL,
  `due_date` date DEFAULT NULL,
  `status` enum('open','done','cancelled') NOT NULL DEFAULT 'open',
  `created_by` int(10) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `completed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_followups_status_due` (`status`,`due_date`),
  KEY `idx_followups_patient` (`patient_id`),
  KEY `idx_followups_appointment` (`appointment_id`),
  CONSTRAINT `fk_followups_patient` FOREIGN KEY (`patient_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_followups_appointment` FOREIGN KEY (`appointment_id`) REFERENCES `appointments` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_followups_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `login_attempts`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `login_attempts` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `email` varchar(150) NOT NULL,
  `ip_address` varchar(45) NOT NULL,
  `attempted_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_email_ip` (`email`,`ip_address`),
  KEY `idx_attempted_at` (`attempted_at`)
) ENGINE=InnoDB AUTO_INCREMENT=18 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `login_rate_limits`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `login_rate_limits` (
  `scope` enum('account','pair') NOT NULL,
  `rate_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `account_key` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `failure_count` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `window_started_at` datetime NOT NULL DEFAULT current_timestamp(),
  `locked_until` datetime DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`scope`,`rate_key`),
  KEY `idx_login_rate_account` (`account_key`),
  KEY `idx_login_rate_updated` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `notifications`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `notifications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `message` text NOT NULL,
  `is_read` tinyint(1) DEFAULT 0,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `link_type` varchar(30) DEFAULT NULL COMMENT 'appointment | record | followup | transaction',
  `link_id` int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_notif_user_read` (`user_id`,`is_read`,`created_at`),
  CONSTRAINT `fk_notifications_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=86 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `patient_code_sequences`;
CREATE TABLE `patient_code_sequences` (
  `year` smallint(5) unsigned NOT NULL,
  `last_seq` int(10) unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`year`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
DROP TABLE IF EXISTS `patient_notification_preferences`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `patient_notification_preferences` (
  `patient_id` int(10) unsigned NOT NULL,
  `in_app_enabled` tinyint(1) NOT NULL DEFAULT 1,
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`patient_id`),
  CONSTRAINT `fk_patient_notification_preferences_user` FOREIGN KEY (`patient_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `password_resets`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `password_resets` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `token_hash` char(64) NOT NULL COMMENT 'SHA-256 of the emailed token, never the token itself',
  `requested_by_ip` varchar(45) DEFAULT NULL,
  `expires_at` datetime NOT NULL,
  `used_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_password_resets_token` (`token_hash`),
  KEY `idx_password_resets_user` (`user_id`,`created_at`),
  KEY `idx_password_resets_expiry` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `password_reset_monthly_usage`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `password_reset_monthly_usage` (
  `user_id` int(10) unsigned NOT NULL,
  `month_start` date NOT NULL,
  `sent_count` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`user_id`,`month_start`),
  CONSTRAINT `fk_password_reset_monthly_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `services`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `sessions` (
  `id` char(64) NOT NULL COMMENT 'SHA-256 of the PHP session id',
  `data` mediumtext DEFAULT NULL COMMENT 'PHP-serialised session payload',
  `last_activity` int(10) unsigned NOT NULL DEFAULT 0 COMMENT 'UNIX timestamp of last write',
  PRIMARY KEY (`id`),
  KEY `idx_sessions_activity` (`last_activity`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `services`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `services` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `service_name` varchar(100) NOT NULL,
  `description` text DEFAULT NULL,
  `price` decimal(10,2) DEFAULT NULL,
  `duration_minutes` int(10) unsigned NOT NULL DEFAULT 60 COMMENT 'Service length in minutes; application accepts 15 through 480',
  `image_name` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL COMMENT 'Private service image filename (random hex)',
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `idx_services_active` (`is_active`,`service_name`)
) ENGINE=InnoDB AUTO_INCREMENT=19 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `users`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `full_name` varchar(100) NOT NULL,
  `email` varchar(150) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `phone_number` varchar(255) DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...) or legacy plain text',
  `phone_number_hash` char(64) DEFAULT NULL COMMENT 'HMAC-SHA256 blind index for phone_number; matching only',
  `emergency_contact` text DEFAULT NULL,
  `emergency_contact_phone` varchar(255) DEFAULT NULL COMMENT 'AES-256-GCM encrypted emergency contact phone',
  `home_address` text DEFAULT NULL,
  `date_of_birth` text DEFAULT NULL,
  `language_preference` varchar(5) NOT NULL DEFAULT 'en',
  `ui_theme` enum('light','dark') NOT NULL DEFAULT 'light',
  `ui_font_scale` decimal(3,2) UNSIGNED NOT NULL DEFAULT 1.00,
  `role` enum('patient','super-admin','secretary') NOT NULL DEFAULT 'patient',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `password_changed_at` datetime DEFAULT NULL,
  `email_verified_at` datetime DEFAULT current_timestamp() COMMENT 'NULL means a public patient signup still needs mailbox verification',
  `mfa_totp_secret` text DEFAULT NULL COMMENT 'AES-256-GCM encrypted TOTP secret for privileged staff accounts',
  `mfa_enabled_at` datetime DEFAULT NULL,
  `mfa_last_used_step` bigint(20) unsigned DEFAULT NULL COMMENT 'Last accepted TOTP time-step; prevents replay',
  `privacy_policy_version` varchar(32) DEFAULT NULL COMMENT 'Policy version accepted at patient registration',
  `privacy_consent_at` datetime DEFAULT NULL COMMENT 'Database time when signup privacy consent was recorded',
  `suspended_at` datetime DEFAULT NULL COMMENT 'Non-null when patient access is suspended pending clinic review',
  `suspension_reason` varchar(255) DEFAULT NULL,
  `archived_at` datetime DEFAULT NULL COMMENT 'Non-null when the account is archived (deactivated); data is kept',
  `archived_by` int(10) unsigned DEFAULT NULL COMMENT 'Staff user who archived the account',
  `patient_code` varchar(20) DEFAULT NULL COMMENT 'Year + yearly sequence, assigned to new patient accounts; never reused',
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  UNIQUE KEY `uniq_users_patient_code` (`patient_code`),
  KEY `idx_users_archived` (`archived_at`),
  KEY `idx_users_phone_hash` (`phone_number_hash`),
  KEY `idx_users_email_verified` (`email_verified_at`)
) ENGINE=InnoDB AUTO_INCREMENT=20 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `pending_patient_signups`;
CREATE TABLE `pending_patient_signups` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `full_name` varchar(100) NOT NULL,
  `email` varchar(150) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `phone_number` varchar(255) DEFAULT NULL,
  `phone_number_hash` char(64) DEFAULT NULL,
  `emergency_contact` text DEFAULT NULL,
  `emergency_contact_phone` varchar(255) DEFAULT NULL,
  `home_address` text DEFAULT NULL,
  `date_of_birth` text DEFAULT NULL,
  `privacy_policy_version` varchar(32) DEFAULT NULL,
  `privacy_consent_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pending_patient_email` (`email`),
  KEY `idx_pending_patient_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `email_verifications`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_verifications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned DEFAULT NULL,
  `pending_signup_id` int(10) unsigned DEFAULT NULL,
  `token_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'SHA-256 of the emailed token; raw token is never stored',
  `expires_at` datetime NOT NULL,
  `used_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_email_verifications_token` (`token_hash`),
  KEY `idx_email_verifications_user_created` (`user_id`,`created_at`),
  KEY `idx_email_verifications_pending_created` (`pending_signup_id`,`created_at`),
  KEY `idx_email_verifications_expiry` (`expires_at`),
  CONSTRAINT `fk_email_verifications_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_email_verifications_pending_signup` FOREIGN KEY (`pending_signup_id`) REFERENCES `pending_patient_signups` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `mfa_recovery_codes`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `mfa_recovery_codes` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` int(10) unsigned NOT NULL,
  `code_hash` varchar(255) NOT NULL COMMENT 'password_hash() of a single-use recovery code',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `used_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_mfa_recovery_user_used` (`user_id`,`used_at`),
  CONSTRAINT `fk_mfa_recovery_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
DROP TABLE IF EXISTS `payment_transactions`;
CREATE TABLE `payment_transactions` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appointment_id` int(10) unsigned NOT NULL COMMENT 'No FK: retain the ledger while an appointment is archived and allow restoration',
  `amount` decimal(10,2) NOT NULL,
  `currency` char(3) NOT NULL DEFAULT 'PHP',
  `method` enum('Cash','E-Cash','Card','E-Wallet','Bank Transfer') NOT NULL,
  `status` enum('Pending','Paid','Cancelled') NOT NULL DEFAULT 'Pending',
  `mobile_country_code` varchar(5) DEFAULT NULL,
  `mobile_number` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `paid_at` datetime DEFAULT NULL,
  `verified_by` int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_appointment` (`appointment_id`),
  KEY `idx_payment_status_created` (`status`,`created_at`),
  CONSTRAINT `fk_payment_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `service_addons`;
CREATE TABLE `service_addons` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `service_id` int(10) unsigned DEFAULT NULL COMMENT 'NULL means available for any service',
  `name` varchar(120) NOT NULL,
  `amount` decimal(10,2) NOT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_by` int(10) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_service_addons_service_active` (`service_id`,`is_active`),
  CONSTRAINT `fk_service_addons_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_service_addons_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `clinic_transactions`;
CREATE TABLE `clinic_transactions` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appointment_id` int(10) unsigned NOT NULL,
  `dental_record_id` int(10) unsigned DEFAULT NULL,
  `patient_id` int(10) unsigned NOT NULL,
  `service_id` int(10) unsigned DEFAULT NULL,
  `service_name` varchar(255) NOT NULL,
  `currency` char(3) NOT NULL DEFAULT 'PHP',
  `base_amount` decimal(10,2) NOT NULL,
  `discount_amount` decimal(10,2) NOT NULL DEFAULT 0.00,
  `discount_reason` varchar(255) DEFAULT NULL,
  `status` enum('Open','Partially paid','Paid','Cancelled') NOT NULL DEFAULT 'Open',
  `created_by` int(10) unsigned DEFAULT NULL,
  `updated_by` int(10) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_clinic_transactions_appointment` (`appointment_id`),
  KEY `idx_clinic_transactions_patient` (`patient_id`,`created_at`),
  KEY `idx_clinic_transactions_status` (`status`,`created_at`),
  CONSTRAINT `fk_clinic_transactions_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_clinic_transactions_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `clinic_transaction_addons`;
CREATE TABLE `clinic_transaction_addons` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `transaction_id` int(10) unsigned NOT NULL,
  `addon_id` int(10) unsigned DEFAULT NULL,
  `name_snapshot` varchar(120) NOT NULL,
  `amount` decimal(10,2) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_transaction_addons_transaction` (`transaction_id`),
  CONSTRAINT `fk_transaction_addons_transaction` FOREIGN KEY (`transaction_id`) REFERENCES `clinic_transactions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_transaction_addons_catalog` FOREIGN KEY (`addon_id`) REFERENCES `service_addons` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `clinic_transaction_payments`;
CREATE TABLE `clinic_transaction_payments` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `transaction_id` int(10) unsigned NOT NULL,
  `source_payment_id` int(10) unsigned DEFAULT NULL COMMENT 'Existing appointment payment confirmation migrated into the invoice ledger',
  `amount` decimal(10,2) NOT NULL,
  `method` enum('Cash','Card','E-Wallet','Bank Transfer') NOT NULL,
  `reference_details` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext when supplied',
  `paid_at` datetime NOT NULL,
  `recorded_by` int(10) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_transaction_payment_source` (`source_payment_id`),
  KEY `idx_transaction_payments_transaction` (`transaction_id`,`paid_at`),
  CONSTRAINT `fk_transaction_payments_transaction` FOREIGN KEY (`transaction_id`) REFERENCES `clinic_transactions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_transaction_payments_recorded_by` FOREIGN KEY (`recorded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `online_payments`;
CREATE TABLE `online_payments` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appointment_id` int(10) unsigned NOT NULL,
  `patient_id` int(10) unsigned NOT NULL,
  `checkout_id` varchar(100) NOT NULL COMMENT 'PayMongo checkout session id (cs_...)',
  `amount` decimal(10,2) NOT NULL,
  `currency` char(3) NOT NULL DEFAULT 'PHP',
  `status` enum('Pending','Paid','Expired') NOT NULL DEFAULT 'Pending',
  `method` enum('Card','E-Wallet') DEFAULT NULL,
  `payment_reference` varchar(100) DEFAULT NULL COMMENT 'PayMongo payment id (pay_...)',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `paid_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_online_payments_checkout` (`checkout_id`),
  KEY `idx_online_payments_appointment` (`appointment_id`,`status`),
  KEY `idx_online_payments_patient` (`patient_id`,`created_at`),
  CONSTRAINT `fk_online_payments_patient` FOREIGN KEY (`patient_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `appointment_followup_notifications`;
CREATE TABLE `appointment_followup_notifications` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appointment_id` int(10) unsigned NOT NULL,
  `email_status` enum('pending','sent','not-configured','failed','skipped') NOT NULL DEFAULT 'pending',
  `attempted_at` datetime DEFAULT NULL,
  `delivered_at` datetime DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_followup_notification_appointment` (`appointment_id`),
  CONSTRAINT `fk_followup_notification_appointment` FOREIGN KEY (`appointment_id`) REFERENCES `appointments` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `patient_no_show_strikes`;
CREATE TABLE `patient_no_show_strikes` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `patient_id` int(10) unsigned NOT NULL,
  `appointment_id` int(10) unsigned NOT NULL,
  `strike_number` tinyint(3) unsigned NOT NULL,
  `created_by` int(10) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `revoked_at` datetime DEFAULT NULL,
  `revoked_by` int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_no_show_appointment` (`appointment_id`),
  KEY `idx_no_show_patient_active` (`patient_id`,`revoked_at`),
  CONSTRAINT `fk_no_show_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_no_show_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DROP TABLE IF EXISTS `clinical_record_images`;
CREATE TABLE `clinical_record_images` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `record_id` int(10) unsigned NOT NULL COMMENT 'No FK so images remain available if the clinical record is archived and restored',
  `storage_name` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `mime_type` varchar(32) NOT NULL,
  `byte_size` int(10) unsigned NOT NULL,
  `description` text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  `image_date` date NOT NULL,
  `uploaded_by` int(10) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_clinical_image_storage` (`storage_name`),
  KEY `idx_clinical_images_record_date` (`record_id`,`image_date`,`id`),
  CONSTRAINT `fk_clinical_image_uploader` FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;


-- Seed data
-- ============================================================

-- Super Admin bootstrap account (Secretary accounts are created by the CLI seed script).
INSERT INTO `users` (`id`, `full_name`, `email`, `password_hash`, `role`) VALUES
(1, 'Super Admin', 'admin@brdental.com', 'CHANGE_ME', 'super-admin');

-- Clinic dentists are directory records only (no login / no doctor role).
INSERT INTO `dentists` (`id`, `user_id`, `full_name`, `specialization`, `phone_number`) VALUES
(1, NULL, 'Dr. Ma. Elena B. Retuerna', 'General Dentistry', NULL),
(2, NULL, 'Dr. John Smith', 'Oral Surgery', NULL);

-- Services
INSERT INTO `services` (`service_name`, `description`, `price`, `duration_minutes`, `is_active`) VALUES
('Dental Cleaning (Prophylaxis)', 'Removal of plaque and tartar deposits. Professional cleaning and polishing.', 800.00, 45, 1),
('Fluoride Application', 'Preventive fluoride treatment to strengthen tooth enamel.', 500.00, 30, 1),
('Composite Filling', 'Tooth-colored restoration for cavities.', 1500.00, 60, 1),
('Tooth Extraction', 'Safe removal of compromised teeth.', 1000.00, 45, 1),
('Removal of Impacted Molar', 'Surgical removal of impacted wisdom teeth.', 5000.00, 90, 1),
('Complete Dentures', 'Full set of removable artificial teeth.', 30000.00, 90, 1),
('Partial Dentures', 'Removable partial artificial teeth.', 15000.00, 60, 1),
('Dental Crowns', 'Custom-fitted caps for damaged teeth.', 8000.00, 90, 1),
('Orthodontic Treatment', 'Braces and alignment correction.', 50000.00, 60, 1);

-- Clinic details
INSERT INTO `clinic_settings` (`id`, `clinic_name`, `phone_number`, `address`) VALUES
(1, 'BR Dental Clinic', '09066636112', '73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite');

-- Clinic hours
INSERT INTO `clinic_schedules` (`id`, `operating_days`, `operating_hours`) VALUES
(1, 'Monday to Saturday', '8:00 AM - 5:00 PM');

-- Dentist availability: Monday to Saturday, 8:00 AM - 5:00 PM
-- (minute 480 = 08:00, minute 1020 = 17:00)
INSERT INTO `dentist_availability` (`dentist_id`, `weekday`, `start_minute`, `end_minute`) VALUES
(1, 1, 480, 1020), (1, 2, 480, 1020), (1, 3, 480, 1020),
(1, 4, 480, 1020), (1, 5, 480, 1020), (1, 6, 480, 1020),
(2, 1, 480, 1020), (2, 2, 480, 1020), (2, 3, 480, 1020),
(2, 4, 480, 1020), (2, 5, 480, 1020), (2, 6, 480, 1020);
