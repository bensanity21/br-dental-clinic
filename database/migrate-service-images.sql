-- Add optional private images to clinic services.
ALTER TABLE services
  ADD COLUMN image_name CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL
  COMMENT 'Private service image filename (random hex)';
