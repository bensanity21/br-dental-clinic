-- Add atomic account and account+IP login throttling counters.
-- Existing login_attempts rows remain available to signup/password-reset limits;
-- fresh login throttling windows begin when this migration is applied.
USE clinic;

CREATE TABLE IF NOT EXISTS login_rate_limits (
  scope ENUM('account','pair') NOT NULL,
  rate_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  account_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  failure_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  window_started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_until DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (scope, rate_key),
  KEY idx_login_rate_account (account_key),
  KEY idx_login_rate_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
