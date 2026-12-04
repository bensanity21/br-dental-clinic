-- migrate-patient-appearance.sql
-- Patient portal display preferences: dark mode + font size scale.
-- Safe to run once on an existing clinic database.

SET @has_theme = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'ui_theme'
);

SET @theme_sql = IF(
  @has_theme = 0,
  'ALTER TABLE users ADD COLUMN ui_theme ENUM(''light'',''dark'') NOT NULL DEFAULT ''light'' AFTER language_preference',
  'SELECT 1 AS already_present'
);
PREPARE theme_stmt FROM @theme_sql;
EXECUTE theme_stmt;
DEALLOCATE PREPARE theme_stmt;

SET @has_scale = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'ui_font_scale'
);

SET @scale_sql = IF(
  @has_scale = 0,
  'ALTER TABLE users ADD COLUMN ui_font_scale DECIMAL(3,2) UNSIGNED NOT NULL DEFAULT 1.00 AFTER ui_theme',
  'SELECT 1 AS already_present'
);
PREPARE scale_stmt FROM @scale_sql;
EXECUTE scale_stmt;
DEALLOCATE PREPARE scale_stmt;

UPDATE users
SET ui_font_scale = 1.00
WHERE ui_font_scale < 0.85 OR ui_font_scale > 1.35;

SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'users'
  AND COLUMN_NAME IN ('ui_theme', 'ui_font_scale');
