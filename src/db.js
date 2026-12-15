import mysql from "mysql2/promise";

export function createPool(config) {
  return mysql.createPool({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.name,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    timezone: "Z",
    enableKeepAlive: true
  });
}

export function createCommandRepository(pool) {
  return {
    async insert(order) {
      await pool.execute(
        `INSERT INTO commandes
          (reference, client_request_id, nom, email, telephone, operateur, montant, devise, statut, ip, user_agent, cree_le)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'XAF', 'EN_ATTENTE', ?, ?, UTC_TIMESTAMP(3))`,
        [order.reference, order.requestId, order.nom, order.email || null, order.telephone, order.operateur, order.montant, order.ip, order.userAgent]
      );
    },

    async findByClientRequestId(requestId) {
      const [rows] = await pool.execute(
        `SELECT reference, client_request_id, nom, email, telephone, operateur, montant, statut,
                saspay_transaction_id, saspay_checkout_url, cree_le
           FROM commandes
          WHERE client_request_id = ?
          LIMIT 1`,
        [requestId]
      );
      return rows[0] || null;
    },

    async findByReference(reference) {
      const [rows] = await pool.execute(
        `SELECT reference, client_request_id, nom, email, telephone, operateur, montant, devise, statut,
                saspay_transaction_id, saspay_checkout_url, saspay_verifie_le,
                jeton_telechargement, jeton_expire_le,
                nb_telechargements, ip, user_agent, cree_le, maj_le
           FROM commandes
          WHERE reference = ?
          LIMIT 1`,
        [reference]
      );
      return rows[0] || null;
    },

    async findByToken(token) {
      const [rows] = await pool.execute(
        `SELECT reference, nom, telephone, statut, jeton_expire_le,
                nb_telechargements
           FROM commandes
          WHERE jeton_telechargement = ?
          LIMIT 1`,
        [token]
      );
      return rows[0] || null;
    },

    async completeDemo(reference, status, token, expiresAt) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET statut = ?,
                jeton_telechargement = ?,
                jeton_expire_le = ?
          WHERE reference = ?
            AND statut = 'EN_ATTENTE'`,
        [status, token, expiresAt, reference]
      );
      return result.affectedRows === 1;
    },

    async incrementDownloadCount(token) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET nb_telechargements = nb_telechargements + 1
          WHERE jeton_telechargement = ?
            AND statut = 'SUCCES'
            AND jeton_expire_le > UTC_TIMESTAMP(3)
            AND nb_telechargements < 5`,
        [token]
      );
      return result.affectedRows === 1;
    },

    async listOrders(filters) {
      const clauses = [];
      const values = [];
      if (filters.status) {
        clauses.push("statut = ?");
        values.push(filters.status);
      }
      if (filters.from) {
        clauses.push("cree_le >= ?");
        values.push(`${filters.from} 00:00:00`);
      }
      if (filters.to) {
        clauses.push("cree_le < DATE_ADD(?, INTERVAL 1 DAY)");
        values.push(`${filters.to} 00:00:00`);
      }
      if (filters.search) {
        clauses.push("(reference LIKE ? OR telephone LIKE ?)");
        values.push(`%${filters.search}%`, `%${filters.search}%`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const [rows] = await pool.execute(
        `SELECT reference, nom, telephone, operateur, montant, devise, statut,
                nb_telechargements, cree_le
           FROM commandes
           ${where}
          ORDER BY cree_le DESC
          LIMIT 200`,
        values
      );
      return rows;
    },

    async getSalesSummary() {
      const [rows] = await pool.execute(
        `SELECT COUNT(*) AS ventes, COALESCE(SUM(montant), 0) AS total_fcfa
           FROM commandes
          WHERE statut = 'SUCCES'`
      );
      return rows[0];
    },

    async regenerateDownloadToken(reference, token) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET jeton_telechargement = ?,
                jeton_expire_le = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 72 HOUR),
                nb_telechargements = 0
          WHERE reference = ?
            AND statut = 'SUCCES'`,
        [token, reference]
      );
      return result.affectedRows === 1;
    },

    // Validation par l'administrateur (paiement reçu hors SasPay, ou essai).
    async validateManually(reference, token, expiresAt) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET statut = 'SUCCES',
                jeton_telechargement = ?,
                jeton_expire_le = ?,
                nb_telechargements = 0
          WHERE reference = ?
            AND statut IN ('EN_ATTENTE', 'ECHEC', 'EXPIRE')`,
        [token, expiresAt, reference]
      );
      return result.affectedRows === 1;
    },

    async saveSasPayPayment(reference, requestId, transactionId, checkoutUrl) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET saspay_transaction_id = ?,
                saspay_checkout_url = ?
          WHERE reference = ?
            AND client_request_id = ?
            AND statut = 'EN_ATTENTE'
            AND (saspay_transaction_id IS NULL OR saspay_transaction_id = ?)`,
        [transactionId, checkoutUrl, reference, requestId, transactionId]
      );
      if (result.affectedRows === 1) return true;
      const [rows] = await pool.execute(
        `SELECT 1
           FROM commandes
          WHERE reference = ?
            AND client_request_id = ?
            AND saspay_transaction_id = ?
            AND statut = 'EN_ATTENTE'
          LIMIT 1`,
        [reference, requestId, transactionId]
      );
      return rows.length === 1;
    },

    async findBySasPayTransactionId(transactionId) {
      const [rows] = await pool.execute(
        `SELECT reference, client_request_id, nom, email, telephone, operateur, montant,
                devise, statut, saspay_transaction_id
           FROM commandes
          WHERE saspay_transaction_id = ?
          LIMIT 1`,
        [transactionId]
      );
      return rows[0] || null;
    },

    async claimSasPayVerification(reference) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET saspay_verifie_le = UTC_TIMESTAMP(3)
          WHERE reference = ?
            AND statut = 'EN_ATTENTE'
            AND saspay_transaction_id IS NOT NULL
            AND (saspay_verifie_le IS NULL
                 OR saspay_verifie_le <= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 4 SECOND))`,
        [reference]
      );
      return result.affectedRows === 1;
    },

    async completeSasPayPayment(reference, status, token, expiresAt) {
      const [result] = await pool.execute(
        `UPDATE commandes
            SET statut = ?,
                jeton_telechargement = ?,
                jeton_expire_le = ?
          WHERE reference = ?
            AND statut = 'EN_ATTENTE'`,
        [status, token, expiresAt, reference]
      );
      return result.affectedRows === 1;
    },

    async applySasPayWebhook(reference, transactionId, status, eventType, payload, token, expiresAt) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.execute(
          `SELECT statut, saspay_transaction_id
             FROM commandes
            WHERE reference = ?
            FOR UPDATE`,
          [reference]
        );
        const order = rows[0];
        if (!order || order.saspay_transaction_id !== transactionId) {
          await connection.rollback();
          return false;
        }
        if (order.statut !== "EN_ATTENTE") {
          await connection.commit();
          return true;
        }
        await connection.execute(
          `INSERT INTO evenements_paiement (reference, type, charge_utile_json)
           VALUES (?, ?, ?)`,
          [reference, eventType, JSON.stringify(payload)]
        );
        const [result] = await connection.execute(
          `UPDATE commandes
              SET statut = ?,
                  jeton_telechargement = ?,
                  jeton_expire_le = ?
            WHERE reference = ?
              AND statut = 'EN_ATTENTE'`,
          [status, token, expiresAt, reference]
        );
        if (result.affectedRows !== 1) {
          throw new Error("La commande a changé pendant le traitement du webhook SasPay.");
        }
        await connection.commit();
        return true;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }
  };
}
