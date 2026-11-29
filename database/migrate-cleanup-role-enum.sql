-- Drop unused role values that the application never grants.
-- Run only after confirming no rows use clinic_admin / master_admin:
--   SELECT role, COUNT(*) FROM users GROUP BY role;
ALTER TABLE `users`
  MODIFY COLUMN `role` ENUM('patient','doctor','super-admin') NOT NULL DEFAULT 'patient';
