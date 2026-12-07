-- À exécuter une seule fois sur une base créée avec l’ancien schema.sql.
-- Pour une base neuve, importer directement sql/schema.sql à la place.
ALTER TABLE commandes
  ADD COLUMN client_request_id CHAR(36) NULL AFTER reference,
  ADD COLUMN email VARCHAR(254) NULL AFTER nom,
  ADD COLUMN saspay_checkout_url VARCHAR(2048) NULL AFTER saspay_transaction_id,
  ADD COLUMN saspay_verifie_le DATETIME(3) NULL AFTER saspay_checkout_url,
  ADD UNIQUE KEY uq_commandes_client_request (client_request_id);

CREATE TABLE IF NOT EXISTS admin_sessions (
  session_id VARCHAR(128) NOT NULL,
  session_data JSON NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (session_id),
  KEY ix_admin_sessions_expiration (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
