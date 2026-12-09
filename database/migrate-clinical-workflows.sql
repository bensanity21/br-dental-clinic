-- Run once on an existing BR Dental Clinic database before deploying this version.
-- Fresh installs receive the same columns and tables from clinic.sql.
ALTER TABLE appointments
  ADD COLUMN visit_type varchar(80) DEFAULT NULL COMMENT 'Optional orthodontic/follow-up visit label' AFTER notes,
  ADD COLUMN source_record_id int(10) unsigned DEFAULT NULL COMMENT 'Dental record that scheduled this follow-up' AFTER visit_type,
  ADD COLUMN followup_sequence smallint(5) unsigned DEFAULT NULL AFTER source_record_id,
  ADD UNIQUE KEY uq_appointments_record_followup (source_record_id, followup_sequence);

ALTER TABLE dental_records
  ADD COLUMN visit_type varchar(80) DEFAULT NULL COMMENT 'Optional orthodontic/follow-up visit label' AFTER treatment_procedure,
  ADD COLUMN medical_history text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER clinical_notes,
  ADD COLUMN dental_history text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER medical_history,
  ADD COLUMN allergies text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER dental_history,
  ADD COLUMN current_medications text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER allergies,
  ADD COLUMN examination_findings text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER current_medications,
  ADD COLUMN treatment_plan text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER examination_findings,
  ADD COLUMN procedures_performed text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER treatment_plan,
  ADD COLUMN prescribed_medication text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER procedures_performed,
  ADD COLUMN follow_up_recommendations text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)' AFTER prescribed_medication,
  ADD COLUMN request_key char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL COMMENT 'Record creation idempotency key' AFTER follow_up_recommendations,
  ADD UNIQUE KEY uq_dental_records_request_key (request_key);

ALTER TABLE users
  ADD COLUMN suspended_at datetime DEFAULT NULL COMMENT 'Non-null when patient access is suspended pending clinic review' AFTER privacy_consent_at,
  ADD COLUMN suspension_reason varchar(255) DEFAULT NULL AFTER suspended_at;

CREATE TABLE IF NOT EXISTS payment_transactions (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  appointment_id int(10) unsigned NOT NULL COMMENT 'No FK: retain the ledger while an appointment is archived and allow restoration',
  amount decimal(10,2) NOT NULL,
  currency char(3) NOT NULL DEFAULT 'PHP',
  method enum('Cash','E-Cash') NOT NULL,
  status enum('Pending','Paid','Cancelled') NOT NULL DEFAULT 'Pending',
  mobile_country_code varchar(5) DEFAULT NULL,
  mobile_number text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  paid_at datetime DEFAULT NULL,
  verified_by int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_appointment (appointment_id),
  KEY idx_payment_status_created (status, created_at),
  CONSTRAINT fk_payment_verified_by FOREIGN KEY (verified_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS patient_no_show_strikes (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  patient_id int(10) unsigned NOT NULL,
  appointment_id int(10) unsigned NOT NULL,
  strike_number tinyint(3) unsigned NOT NULL,
  created_by int(10) unsigned DEFAULT NULL,
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  revoked_at datetime DEFAULT NULL,
  revoked_by int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_no_show_appointment (appointment_id),
  KEY idx_no_show_patient_active (patient_id, revoked_at),
  CONSTRAINT fk_no_show_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_no_show_revoked_by FOREIGN KEY (revoked_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS clinical_record_images (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  record_id int(10) unsigned NOT NULL COMMENT 'No FK so images remain available if the clinical record is archived and restored',
  storage_name char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  mime_type varchar(32) NOT NULL,
  byte_size int(10) unsigned NOT NULL,
  description text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext (v2:...)',
  image_date date NOT NULL,
  uploaded_by int(10) unsigned DEFAULT NULL,
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (id),
  UNIQUE KEY uq_clinical_image_storage (storage_name),
  KEY idx_clinical_images_record_date (record_id, image_date, id),
  CONSTRAINT fk_clinical_image_uploader FOREIGN KEY (uploaded_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
