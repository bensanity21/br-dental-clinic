-- Track when a password was last changed so sessions issued before that
-- moment can be revoked cleanly without scanning PHP-serialised session blobs.
ALTER TABLE `users`
  ADD COLUMN `password_changed_at` DATETIME NULL DEFAULT NULL AFTER `created_at`;
