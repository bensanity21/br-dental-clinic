-- Move unverified public signups out of users until the email owner verifies.
-- Apply once after migrate-mfa-email-verification.sql.

CREATE TABLE pending_patient_signups (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  phone_number VARCHAR(255) DEFAULT NULL COMMENT 'AES-256-GCM ciphertext or legacy plain text',
  phone_number_hash CHAR(64) DEFAULT NULL COMMENT 'HMAC-SHA256 blind index for phone_number',
  emergency_contact TEXT DEFAULT NULL,
  emergency_contact_phone VARCHAR(255) DEFAULT NULL,
  home_address TEXT DEFAULT NULL,
  date_of_birth TEXT DEFAULT NULL,
  privacy_policy_version VARCHAR(32) DEFAULT NULL,
  privacy_consent_at DATETIME DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pending_patient_email (email),
  KEY idx_pending_patient_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE email_verifications
  MODIFY user_id INT UNSIGNED NULL,
  ADD COLUMN pending_signup_id INT UNSIGNED NULL AFTER user_id,
  ADD KEY idx_email_verifications_pending_created (pending_signup_id, created_at),
  ADD CONSTRAINT fk_email_verifications_pending_signup
    FOREIGN KEY (pending_signup_id) REFERENCES pending_patient_signups (id) ON DELETE CASCADE;

-- Preserve existing unverified signups and their encrypted data in the staging
-- table. No patient code is allocated until the email is verified.
INSERT INTO pending_patient_signups (
  full_name, email, password_hash, phone_number, phone_number_hash,
  emergency_contact, emergency_contact_phone, home_address, date_of_birth,
  privacy_policy_version, privacy_consent_at, created_at
)
SELECT full_name, email, password_hash, phone_number, phone_number_hash,
       emergency_contact, emergency_contact_phone, home_address, date_of_birth,
       privacy_policy_version, privacy_consent_at, COALESCE(created_at, CURRENT_TIMESTAMP)
FROM users
WHERE role = 'patient' AND email_verified_at IS NULL;

UPDATE email_verifications ev
JOIN users u ON u.id = ev.user_id
JOIN pending_patient_signups p ON p.email = u.email
SET ev.pending_signup_id = p.id, ev.user_id = NULL
WHERE u.role = 'patient' AND u.email_verified_at IS NULL;

DELETE FROM users WHERE role = 'patient' AND email_verified_at IS NULL;
