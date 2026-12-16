export const migration = {
  id: 20,
  up(database) {
    database.exec(`
      CREATE TABLE sites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id TEXT NOT NULL UNIQUE REFERENCES files(id) ON DELETE RESTRICT,
        slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
        is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
        created_at INTEGER NOT NULL,
        total_visits INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE site_visitors (
        site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
        visitor_hash TEXT NOT NULL,
        PRIMARY KEY (site_id, visitor_hash)
      ) WITHOUT ROWID;
    `);
  },
};
