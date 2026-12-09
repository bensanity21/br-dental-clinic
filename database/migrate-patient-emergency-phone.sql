-- Add separate encrypted emergency contact phone storage to existing databases.
USE clinic;

SET @has_emergency_phone = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'emergency_contact_phone'
);
SET @add_emergency_phone = IF(
  @has_emergency_phone = 0,
  "ALTER TABLE users ADD COLUMN emergency_contact_phone VARCHAR(255) NULL COMMENT 'AES-256-GCM encrypted emergency contact phone' AFTER emergency_contact",
  'SELECT 1'
);
PREPARE emergency_phone_stmt FROM @add_emergency_phone;
EXECUTE emergency_phone_stmt;
DEALLOCATE PREPARE emergency_phone_stmt;
