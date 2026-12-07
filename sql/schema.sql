CREATE TABLE IF NOT EXISTS commandes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reference VARCHAR(20) NOT NULL,
  client_request_id CHAR(36) NULL,
  nom VARCHAR(60) NOT NULL,
  email VARCHAR(254) NULL,
  telephone CHAR(9) NOT NULL,
  operateur ENUM('mtn', 'orange') NOT NULL,
  montant INT UNSIGNED NOT NULL,
  devise CHAR(3) NOT NULL DEFAULT 'XAF',
  statut ENUM('EN_ATTENTE', 'SUCCES', 'ECHEC', 'EXPIRE') NOT NULL DEFAULT 'EN_ATTENTE',
  saspay_transaction_id VARCHAR(100) NULL,
  saspay_checkout_url VARCHAR(2048) NULL,
  saspay_verifie_le DATETIME(3) NULL,
  jeton_telechargement CHAR(64) NULL,
  jeton_expire_le DATETIME(3) NULL,
  nb_telechargements TINYINT UNSIGNED NOT NULL DEFAULT 0,
  ip VARCHAR(45) NULL,
  user_agent VARCHAR(512) NULL,
  cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  maj_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_commandes_reference (reference),
  UNIQUE KEY uq_commandes_client_request (client_request_id),
  UNIQUE KEY uq_commandes_saspay_transaction (saspay_transaction_id),
  UNIQUE KEY uq_commandes_jeton (jeton_telechargement),
  KEY ix_commandes_statut_date (statut, cree_le),
  KEY ix_commandes_telephone (telephone),
  CONSTRAINT chk_commandes_montant CHECK (montant > 0),
  CONSTRAINT chk_commandes_telechargements CHECK (nb_telechargements <= 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS evenements_paiement (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reference VARCHAR(20) NOT NULL,
  type VARCHAR(80) NOT NULL,
  charge_utile_json JSON NOT NULL,
  recu_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_evenements_reference_date (reference, recu_le),
  CONSTRAINT fk_evenements_commande
    FOREIGN KEY (reference) REFERENCES commandes (reference)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_sessions (
  session_id VARCHAR(128) NOT NULL,
  session_data JSON NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (session_id),
  KEY ix_admin_sessions_expiration (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
