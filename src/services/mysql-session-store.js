import session from "express-session";

const DEFAULT_SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;

function expirationDate(sessionData) {
  const expires = sessionData.cookie?.expires;
  if (expires) return new Date(expires);
  const maxAge = sessionData.cookie?.originalMaxAge;
  return new Date(Date.now() + (Number.isFinite(maxAge) ? maxAge : DEFAULT_SESSION_LIFETIME_MS));
}

export class MySQLSessionStore extends session.Store {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  get(sessionId, callback) {
    this.pool.execute(
      `SELECT session_data
         FROM admin_sessions
        WHERE session_id = ?
          AND expires_at > UTC_TIMESTAMP(3)
        LIMIT 1`,
      [sessionId]
    ).then(([rows]) => {
      if (!rows[0]) return callback(null, null);
      const data = rows[0].session_data;
      callback(null, typeof data === "string" ? JSON.parse(data) : data);
    }).catch(callback);
  }

  set(sessionId, sessionData, callback = () => {}) {
    this.pool.execute(
      `INSERT INTO admin_sessions (session_id, session_data, expires_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         session_data = VALUES(session_data),
         expires_at = VALUES(expires_at)`,
      [sessionId, JSON.stringify(sessionData), expirationDate(sessionData)]
    ).then(() => callback()).catch(callback);
  }

  destroy(sessionId, callback = () => {}) {
    this.pool.execute("DELETE FROM admin_sessions WHERE session_id = ?", [sessionId])
      .then(() => callback()).catch(callback);
  }

  touch(sessionId, sessionData, callback = () => {}) {
    this.pool.execute(
      `UPDATE admin_sessions
          SET expires_at = ?
        WHERE session_id = ?`,
      [expirationDate(sessionData), sessionId]
    ).then(() => callback()).catch(callback);
  }

  async clearExpired() {
    const [result] = await this.pool.execute(
      "DELETE FROM admin_sessions WHERE expires_at <= UTC_TIMESTAMP(3)"
    );
    return result.affectedRows;
  }
}
