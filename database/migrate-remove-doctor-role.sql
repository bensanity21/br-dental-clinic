-- migrate-remove-doctor-role.sql
-- Remove the legacy `doctor` login role. Remaining login roles: patient, super-admin.
-- Clinic dentists stay in the `dentists` directory table (no user account).
--
-- Run: mysql -u root clinic < database/migrate-remove-doctor-role.sql
-- Review the SELECT results before/after. Doctor user rows are soft-disabled by
-- moving them into `archives` when possible; appointments keep dentist_id.

-- 1) Unlink dentist directory rows from doctor user accounts (keep the dentists).
UPDATE dentists d
JOIN users u ON d.user_id = u.id AND u.role = 'doctor'
SET d.user_id = NULL;

-- 2) Archive (soft-delete) remaining doctor login accounts so they cannot sign in.
--    Password hashes and history are preserved in archives.record_data for audit.
INSERT INTO archives (original_table, record_id, record_data, deleted_by)
SELECT 'users', u.id, JSON_OBJECT(
    'id', u.id,
    'full_name', u.full_name,
    'email', u.email,
    'password_hash', u.password_hash,
    'role', u.role,
    'phone_number', u.phone_number,
    'phone_number_hash', u.phone_number_hash,
    'created_at', u.created_at
), NULL
FROM users u
WHERE u.role = 'doctor'
  AND NOT EXISTS (
    SELECT 1 FROM archives a
    WHERE a.original_table = 'users' AND a.record_id = u.id
  );

DELETE FROM users WHERE role = 'doctor';

-- 3) Tighten the role enum for new installs (MySQL 8+ / MariaDB 10.4+).
--    If this fails on your server version, leave the enum as-is; the app
--    already rejects non patient/super-admin roles in PHP.
ALTER TABLE users
  MODIFY COLUMN role ENUM('patient','super-admin') NOT NULL DEFAULT 'patient';

-- Verification
SELECT role, COUNT(*) AS n FROM users GROUP BY role;
SELECT id, full_name, specialization, user_id FROM dentists;
