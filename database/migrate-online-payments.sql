-- Online payment (PayMongo Checkout) for patients.
-- Run once on an existing database, e.g. in phpMyAdmin with the clinic database selected.
CREATE TABLE IF NOT EXISTS `online_payments` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `appointment_id` int(10) unsigned NOT NULL,
  `patient_id` int(10) unsigned NOT NULL,
  `checkout_id` varchar(100) NOT NULL COMMENT 'PayMongo checkout session id (cs_...)',
  `amount` decimal(10,2) NOT NULL,
  `currency` char(3) NOT NULL DEFAULT 'PHP',
  `status` enum('Pending','Paid','Expired') NOT NULL DEFAULT 'Pending',
  `method` enum('Card','E-Wallet') DEFAULT NULL,
  `payment_reference` varchar(100) DEFAULT NULL COMMENT 'PayMongo payment id (pay_...)',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `paid_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_online_payments_checkout` (`checkout_id`),
  KEY `idx_online_payments_appointment` (`appointment_id`,`status`),
  KEY `idx_online_payments_patient` (`patient_id`,`created_at`),
  CONSTRAINT `fk_online_payments_patient` FOREIGN KEY (`patient_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
