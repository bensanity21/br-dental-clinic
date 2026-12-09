-- Record the privacy policy version and consent time for new registrations.
USE clinic;

SET @has_privacy_version = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'privacy_policy_version'
);
SET @add_privacy_version = IF(
  @has_privacy_version = 0,
  "ALTER TABLE users ADD COLUMN privacy_policy_version VARCHAR(32) NULL COMMENT 'Policy version accepted at patient registration'",
  'SELECT 1'
);
PREPARE add_privacy_version_stmt FROM @add_privacy_version;
EXECUTE add_privacy_version_stmt;
DEALLOCATE PREPARE add_privacy_version_stmt;

SET @has_privacy_consent_at = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'privacy_consent_at'
);
SET @add_privacy_consent_at = IF(
  @has_privacy_consent_at = 0,
  "ALTER TABLE users ADD COLUMN privacy_consent_at DATETIME NULL COMMENT 'Database time when signup privacy consent was recorded'",
  'SELECT 1'
);
PREPARE add_privacy_consent_at_stmt FROM @add_privacy_consent_at;
EXECUTE add_privacy_consent_at_stmt;
DEALLOCATE PREPARE add_privacy_consent_at_stmt;
