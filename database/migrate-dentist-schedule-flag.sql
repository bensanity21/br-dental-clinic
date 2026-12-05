-- migrate-dentist-schedule-flag.sql
-- Distinguish never-configured dentists (use clinic hours) from explicitly
-- saved schedules (including "all days off" = unavailable).

SET @has_col = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'dentists'
    AND COLUMN_NAME = 'has_custom_schedule'
);

SET @sql = IF(
  @has_col = 0,
  'ALTER TABLE dentists ADD COLUMN has_custom_schedule TINYINT(1) NOT NULL DEFAULT 0 AFTER user_id',
  'SELECT 1 AS already_present'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Dentists that already have weekly rows are treated as custom-configured.
UPDATE dentists d
SET d.has_custom_schedule = 1
WHERE EXISTS (SELECT 1 FROM dentist_availability a WHERE a.dentist_id = d.id);

SELECT COLUMN_NAME, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'dentists'
  AND COLUMN_NAME = 'has_custom_schedule';
