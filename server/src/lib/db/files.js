function parseFileMeta(file) {
  if (file?.meta) {
    try {
      file.meta = JSON.parse(file.meta);
    } catch {
      file.meta = null;
    }
  }
  return file;
}

export function createFileUtils({ db }) {
  return {
    createFile(
      id,
      userId,
      filename,
      storedFilename,
      path,
      mimeType,
      size,
      hash = null,
      meta = null
    ) {
      const stmt = db.prepare(`
      INSERT INTO files (id, user_id, filename, stored_filename, path, mime_type, size, hash, meta, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
      const metaJson = meta ? JSON.stringify(meta) : null;
      const result = stmt.run(
        id,
        userId,
        filename,
        storedFilename,
        path,
        mimeType,
        size,
        hash,
        metaJson,
        Date.now()
      );
      return result.changes > 0 ? id : null;
    },

    getFileById(fileId) {
      const stmt = db.prepare("SELECT * FROM files WHERE id = ?");
      return parseFileMeta(stmt.get(fileId));
    },

    getFileByIdAndUser(fileId, userId) {
      const stmt = db.prepare("SELECT * FROM files WHERE id = ? AND user_id = ?");
      return parseFileMeta(stmt.get(fileId, userId));
    },

    getSiteFile(siteId, userId) {
      return parseFileMeta(
        db
          .query(
            `
        SELECT f.* FROM files f JOIN sites s ON s.file_id = f.id
        WHERE s.id = ? AND f.user_id = ?`
          )
          .get(siteId, userId)
      );
    },

    hasFilename(userId, filename) {
      return !!db
        .query("SELECT 1 FROM files WHERE user_id = ? AND filename = ? COLLATE NOCASE LIMIT 1")
        .get(userId, filename);
    },

    getFileByUserIdAndHash(userId, hash) {
      const stmt = db.prepare(
        `SELECT * FROM files WHERE user_id = ? AND hash = ?
          AND COALESCE(json_extract(meta, '$.type'), '') NOT IN ('generated', 'generated-document')
          ORDER BY created_at ASC LIMIT 1`
      );
      return parseFileMeta(stmt.get(userId, hash));
    },

    getFilesByUserId(userId) {
      const stmt = db.prepare(`SELECT f.*, s.slug AS site_slug FROM files f
        LEFT JOIN sites s ON s.file_id = f.id WHERE f.user_id = ? ORDER BY f.created_at DESC`);
      return stmt.all(userId).map(parseFileMeta);
    },

    getGeneratedFiles(userId) {
      const stmt = db.prepare(
        "SELECT * FROM files WHERE user_id = ? AND json_extract(meta, '$.type') = 'generated' ORDER BY created_at DESC"
      );
      return stmt.all(userId).map(parseFileMeta);
    },

    getLatestGeneratedReplyFiles(chatId, userId, replacedMessageId = null) {
      return db
        .query(
          `
        WITH outputs AS (
          SELECT m.id AS reply, m.created_at AS sent, m.rowid AS seq,
                 f.id, f.filename, f.created_at, f.rowid AS file_seq
          FROM messages m
          LEFT JOIN message_files mf ON mf.message_id = m.id
          LEFT JOIN files f ON f.id = mf.file_id AND f.user_id = m.user_id
            AND json_extract(f.meta, '$.type') IN ('generated', 'generated-document')
            AND COALESCE(json_extract(f.meta, '$.chatId'), m.chat_id) = m.chat_id
          WHERE m.chat_id = ? AND m.user_id = ? AND m.role = 'assistant' AND m.id IS NOT ?
            AND (f.id IS NOT NULL OR json_extract(m.metadata, '$.generatedFileDeleted') = 1
                 OR json_extract(m.metadata, '$.generatedFileDownloadFailed') = 1)
        )
        SELECT id, filename FROM outputs
        WHERE reply = (SELECT reply FROM outputs ORDER BY sent DESC, seq DESC LIMIT 1)
          AND id IS NOT NULL
        ORDER BY created_at DESC, file_seq DESC
      `
        )
        .all(chatId, userId, replacedMessageId);
    },

    toggleFileFavorite(fileId) {
      const row = db
        .prepare(
          "UPDATE files SET is_favorite = 1 - is_favorite WHERE id = ? RETURNING is_favorite"
        )
        .get(fileId);
      return !!row?.is_favorite;
    },

    getFilesByIdsForUser(fileIds, userId) {
      if (!fileIds || fileIds.length === 0) {
        return [];
      }
      const placeholders = fileIds.map(() => "?").join(",");
      const stmt = db.prepare(`SELECT * FROM files WHERE id IN (${placeholders}) AND user_id = ?`);
      return stmt.all(...fileIds, userId).map(parseFileMeta);
    },

    getFileCountByPath(filePath) {
      const stmt = db.prepare("SELECT COUNT(*) as count FROM files WHERE path = ?");
      return stmt.get(filePath).count;
    },

    updateFileMetadata(fileId, meta) {
      const stmt = db.prepare("UPDATE files SET meta = ? WHERE id = ?");
      const metaJson = JSON.stringify(meta);
      stmt.run(metaJson, fileId);
    },

    deleteFile(fileId) {
      const stmt = db.prepare("DELETE FROM files WHERE id = ?");
      const result = stmt.run(fileId);
      return result.changes > 0;
    },

    getFileCountByUserId(userId) {
      const stmt = db.prepare("SELECT COUNT(*) as count FROM files WHERE user_id = ?");
      const result = stmt.get(userId);
      return result.count;
    },

    getStorageUsedByUserId(userId) {
      const stmt = db.prepare("SELECT SUM(size) as total FROM files WHERE user_id = ?");
      const result = stmt.get(userId);
      return result.total || 0;
    },
  };
}
