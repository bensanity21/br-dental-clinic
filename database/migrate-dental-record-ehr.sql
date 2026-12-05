-- migrate-dental-record-ehr.sql
-- Structured EHR fields on dental_records (SOAP / odontogram / follow-up).

SET @cols = (
  SELECT GROUP_CONCAT(COLUMN_NAME)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'dental_records'
    AND COLUMN_NAME IN ('chief_complaint','diagnosis','teeth_treated','tooth_surfaces','materials_used','anesthesia_used','follow_up_date')
);

-- Add missing columns one by one (safe if already present).
SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%chief_complaint%',
  'ALTER TABLE dental_records ADD COLUMN chief_complaint VARCHAR(255) NULL AFTER clinical_notes', 'SELECT 1');
PREPARE s1 FROM @sql; EXECUTE s1; DEALLOCATE PREPARE s1;

SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%diagnosis%',
  'ALTER TABLE dental_records ADD COLUMN diagnosis VARCHAR(255) NULL AFTER chief_complaint', 'SELECT 1');
PREPARE s2 FROM @sql; EXECUTE s2; DEALLOCATE PREPARE s2;

SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%teeth_treated%',
  'ALTER TABLE dental_records ADD COLUMN teeth_treated VARCHAR(100) NULL AFTER diagnosis', 'SELECT 1');
PREPARE s3 FROM @sql; EXECUTE s3; DEALLOCATE PREPARE s3;

SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%tooth_surfaces%',
  'ALTER TABLE dental_records ADD COLUMN tooth_surfaces VARCHAR(100) NULL AFTER teeth_treated', 'SELECT 1');
PREPARE s4 FROM @sql; EXECUTE s4; DEALLOCATE PREPARE s4;

SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%materials_used%',
  'ALTER TABLE dental_records ADD COLUMN materials_used VARCHAR(255) NULL AFTER tooth_surfaces', 'SELECT 1');
PREPARE s5 FROM @sql; EXECUTE s5; DEALLOCATE PREPARE s5;

SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%anesthesia_used%',
  'ALTER TABLE dental_records ADD COLUMN anesthesia_used VARCHAR(255) NULL AFTER materials_used', 'SELECT 1');
PREPARE s6 FROM @sql; EXECUTE s6; DEALLOCATE PREPARE s6;

SET @sql = IF(@cols IS NULL OR @cols NOT LIKE '%follow_up_date%',
  'ALTER TABLE dental_records ADD COLUMN follow_up_date DATE NULL AFTER anesthesia_used', 'SELECT 1');
PREPARE s7 FROM @sql; EXECUTE s7; DEALLOCATE PREPARE s7;

SELECT COLUMN_NAME FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dental_records'
  AND COLUMN_NAME IN ('chief_complaint','diagnosis','teeth_treated','tooth_surfaces','materials_used','anesthesia_used','follow_up_date')
ORDER BY ORDINAL_POSITION;
