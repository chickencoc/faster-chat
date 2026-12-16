export const migration = {
  id: 21,
  up(database) {
    database.exec(`
      CREATE TABLE site_sessions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX idx_site_sessions_user ON site_sessions(user_id);
      CREATE INDEX idx_site_sessions_expiry ON site_sessions(expires_at);
    `);
  },
};
