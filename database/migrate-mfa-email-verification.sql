-- Apply once to an existing clinic database during a maintenance window.
-- Existing accounts are retained as verified so current patients/staff do not
-- lose access. Public self-signup explicitly inserts email_verified_at = NULL.

ALTER TABLE users
  ADD COLUMN email_verified_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP
    COMMENT 'NULL means a public patient signup still needs mailbox verification',
  ADD COLUMN mfa_totp_secret TEXT NULL
    COMMENT 'AES-256-GCM encrypted TOTP secret for super-admin accounts',
  ADD COLUMN mfa_enabled_at DATETIME NULL,
  ADD COLUMN mfa_last_used_step BIGINT UNSIGNED NULL
    COMMENT 'Last accepted TOTP time-step; prevents replay',
  ADD KEY idx_users_email_verified (email_verified_at);

UPDATE users SET email_verified_at = NOW() WHERE email_verified_at IS NULL;

CREATE TABLE email_verifications (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
    COMMENT 'SHA-256 of the emailed token; raw token is never stored',
  expires_at DATETIME NOT NULL,
  used_at DATETIME DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_email_verifications_token (token_hash),
  KEY idx_email_verifications_user_created (user_id, created_at),
  KEY idx_email_verifications_expiry (expires_at),
  CONSTRAINT fk_email_verifications_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE mfa_recovery_codes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  code_hash VARCHAR(255) NOT NULL COMMENT 'password_hash() of a single-use recovery code',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at DATETIME DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_mfa_recovery_user_used (user_id, used_at),
  CONSTRAINT fk_mfa_recovery_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
