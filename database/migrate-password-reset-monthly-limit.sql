-- Add per-account calendar-month reset email usage tracking.
-- Apply to existing installations after password_resets exists.
-- Reversible: DROP TABLE IF EXISTS `password_reset_monthly_usage`;
USE `clinic`;

CREATE TABLE IF NOT EXISTS `password_reset_monthly_usage` (
  `user_id` INT UNSIGNED NOT NULL,
  `month_start` DATE NOT NULL,
  `sent_count` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `month_start`),
  CONSTRAINT `fk_password_reset_monthly_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
