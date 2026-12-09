-- Apply once to an existing BR Dental Clinic database using a migration account.
-- Back up the database before running this script.
ALTER TABLE users
  MODIFY COLUMN role enum('patient','super-admin','secretary') NOT NULL DEFAULT 'patient';

ALTER TABLE payment_transactions
  MODIFY COLUMN method enum('Cash','E-Cash','Card','E-Wallet','Bank Transfer') NOT NULL;

ALTER TABLE appointments
  ADD COLUMN source_appointment_id int(10) unsigned DEFAULT NULL COMMENT 'Earlier appointment this follow-up continues' AFTER source_record_id,
  ADD COLUMN followup_request_key char(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL COMMENT 'Idempotency key for staff-created follow-up series' AFTER followup_sequence,
  ADD UNIQUE KEY uq_appointments_followup_request (followup_request_key,followup_sequence);

CREATE TABLE IF NOT EXISTS service_addons (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  service_id int(10) unsigned DEFAULT NULL COMMENT 'NULL means available for any service',
  name varchar(120) NOT NULL,
  amount decimal(10,2) NOT NULL,
  is_active tinyint(1) NOT NULL DEFAULT 1,
  created_by int(10) unsigned DEFAULT NULL,
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (id),
  KEY idx_service_addons_service_active (service_id,is_active),
  CONSTRAINT fk_service_addons_service FOREIGN KEY (service_id) REFERENCES services (id) ON DELETE SET NULL,
  CONSTRAINT fk_service_addons_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS clinic_transactions (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  appointment_id int(10) unsigned NOT NULL,
  dental_record_id int(10) unsigned DEFAULT NULL,
  patient_id int(10) unsigned NOT NULL,
  service_id int(10) unsigned DEFAULT NULL,
  service_name varchar(255) NOT NULL,
  currency char(3) NOT NULL DEFAULT 'PHP',
  base_amount decimal(10,2) NOT NULL,
  discount_amount decimal(10,2) NOT NULL DEFAULT 0.00,
  discount_reason varchar(255) DEFAULT NULL,
  status enum('Open','Partially paid','Paid','Cancelled') NOT NULL DEFAULT 'Open',
  created_by int(10) unsigned DEFAULT NULL,
  updated_by int(10) unsigned DEFAULT NULL,
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (id),
  UNIQUE KEY uq_clinic_transactions_appointment (appointment_id),
  KEY idx_clinic_transactions_patient (patient_id,created_at),
  KEY idx_clinic_transactions_status (status,created_at),
  CONSTRAINT fk_clinic_transactions_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_clinic_transactions_updated_by FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS clinic_transaction_addons (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  transaction_id int(10) unsigned NOT NULL,
  addon_id int(10) unsigned DEFAULT NULL,
  name_snapshot varchar(120) NOT NULL,
  amount decimal(10,2) NOT NULL,
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (id),
  KEY idx_transaction_addons_transaction (transaction_id),
  CONSTRAINT fk_transaction_addons_transaction FOREIGN KEY (transaction_id) REFERENCES clinic_transactions (id) ON DELETE CASCADE,
  CONSTRAINT fk_transaction_addons_catalog FOREIGN KEY (addon_id) REFERENCES service_addons (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS clinic_transaction_payments (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  transaction_id int(10) unsigned NOT NULL,
  source_payment_id int(10) unsigned DEFAULT NULL COMMENT 'Existing appointment payment confirmation migrated into the invoice ledger',
  amount decimal(10,2) NOT NULL,
  method enum('Cash','Card','E-Wallet','Bank Transfer') NOT NULL,
  reference_details text DEFAULT NULL COMMENT 'AES-256-GCM ciphertext when supplied',
  paid_at datetime NOT NULL,
  recorded_by int(10) unsigned DEFAULT NULL,
  created_at timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (id),
  UNIQUE KEY uq_transaction_payment_source (source_payment_id),
  KEY idx_transaction_payments_transaction (transaction_id,paid_at),
  CONSTRAINT fk_transaction_payments_transaction FOREIGN KEY (transaction_id) REFERENCES clinic_transactions (id) ON DELETE CASCADE,
  CONSTRAINT fk_transaction_payments_recorded_by FOREIGN KEY (recorded_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS appointment_followup_notifications (
  id int(10) unsigned NOT NULL AUTO_INCREMENT,
  appointment_id int(10) unsigned NOT NULL,
  email_status enum('pending','sent','not-configured','failed','skipped') NOT NULL DEFAULT 'pending',
  attempted_at datetime DEFAULT NULL,
  delivered_at datetime DEFAULT NULL,
  updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (id),
  UNIQUE KEY uq_followup_notification_appointment (appointment_id),
  CONSTRAINT fk_followup_notification_appointment FOREIGN KEY (appointment_id) REFERENCES appointments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Preserve billing history for visits completed before this release.
INSERT IGNORE INTO clinic_transactions
  (appointment_id, dental_record_id, patient_id, service_id, service_name, currency, base_amount, status, created_at)
SELECT a.id, dr.id, a.patient_id, a.service_id, s.service_name, 'PHP', COALESCE(pt.amount, s.price), 'Open', a.updated_at
FROM appointments a
JOIN services s ON s.id = a.service_id
LEFT JOIN dental_records dr ON dr.appointment_id = a.id
LEFT JOIN payment_transactions pt ON pt.appointment_id = a.id
WHERE a.status = 'Completed';

INSERT IGNORE INTO clinic_transaction_payments
  (transaction_id, source_payment_id, amount, method, paid_at, recorded_by)
SELECT t.id, pt.id, pt.amount,
       CASE WHEN pt.method = 'E-Cash' THEN 'E-Wallet'
            WHEN pt.method IN ('Cash','Card','E-Wallet','Bank Transfer') THEN pt.method
            ELSE 'Cash' END,
       COALESCE(pt.paid_at, pt.created_at), pt.verified_by
FROM clinic_transactions t
JOIN payment_transactions pt ON pt.appointment_id = t.appointment_id AND pt.status = 'Paid'
WHERE t.status <> 'Cancelled';

UPDATE clinic_transactions t
LEFT JOIN (
  SELECT transaction_id, SUM(amount) AS paid FROM clinic_transaction_payments GROUP BY transaction_id
) p ON p.transaction_id = t.id
LEFT JOIN (
  SELECT transaction_id, SUM(amount) AS addons FROM clinic_transaction_addons GROUP BY transaction_id
) a ON a.transaction_id = t.id
SET t.status = CASE
  WHEN COALESCE(p.paid, 0) <= 0 THEN 'Open'
  WHEN COALESCE(p.paid, 0) + 0.0001 >= t.base_amount + COALESCE(a.addons, 0) - t.discount_amount THEN 'Paid'
  ELSE 'Partially paid'
END
WHERE t.status <> 'Cancelled';
