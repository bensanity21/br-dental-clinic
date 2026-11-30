-- Run this before the one-time PHP backfill so encrypted values fit the column.
ALTER TABLE dentists
    MODIFY COLUMN phone_number VARCHAR(255) DEFAULT NULL
    COMMENT 'AES-256-GCM ciphertext (v2:...)';