function parseMessageMetadata(message) {
  if (message?.metadata) {
    try {
      message.metadata = JSON.parse(message.metadata);
    } catch {
      message.metadata = null;
    }
  }
  return message;
}

export function createChatUtils({ db }) {
  // Batch fetch file IDs for messages, ordered by created_at ASC, rowid ASC
  function getMessageFileIds(messageIds) {
    if (!messageIds || messageIds.length === 0) {
      return {};
    }
    const placeholders = messageIds.map(() => "?").join(",");
    const stmt = db.prepare(
      `SELECT message_id, file_id FROM message_files WHERE message_id IN (${placeholders}) ORDER BY created_at ASC, rowid ASC`
    );
    const rows = stmt.all(...messageIds);

    // Group file_ids by message_id
    const result = {};
    for (const row of rows) {
      if (!result[row.message_id]) {
        result[row.message_id] = [];
      }
      result[row.message_id].push(row.file_id);
    }
    return result;
  }

  // Attach file_ids to messages in memory
  function attachFileIds(messages) {
    if (!messages || messages.length === 0) {
      return messages;
    }
    const messageIds = messages.map((m) => m.id);
    const fileIdMap = getMessageFileIds(messageIds);
    for (const msg of messages) {
      msg.file_ids = fileIdMap[msg.id] ?? null;
    }
    return messages;
  }

  return {
    createChat(id, userId, title = null, folderId = null, createdAt = Date.now()) {
      const now = createdAt;
      const stmt = db.prepare(`
      INSERT INTO chats (id, user_id, title, folder_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
      stmt.run(id, userId, title, folderId, now, now);
      return {
        id,
        user_id: userId,
        title,
        folder_id: folderId,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
    },

    getChatById(chatId) {
      const stmt = db.prepare("SELECT * FROM chats WHERE id = ? AND deleted_at IS NULL");
      return stmt.get(chatId);
    },

    getChatByIdAndUser(chatId, userId) {
      const stmt = db.prepare(
        "SELECT * FROM chats WHERE id = ? AND user_id = ? AND deleted_at IS NULL"
      );
      return stmt.get(chatId, userId);
    },

    getArchivedChatsByUserId(userId) {
      const stmt = db.prepare(`
      SELECT * FROM chats
      WHERE user_id = ? AND deleted_at IS NULL AND archived_at IS NOT NULL
      ORDER BY archived_at DESC
    `);
      return stmt.all(userId);
    },

    updateChatTitle(chatId, title) {
      const now = Date.now();
      const stmt = db.prepare("UPDATE chats SET title = ?, updated_at = ? WHERE id = ?");
      stmt.run(title, now, chatId);
    },

    setChatTitleIfEmpty(chatId, title) {
      const now = Date.now();
      const stmt = db.prepare(
        "UPDATE chats SET title = ?, updated_at = ? WHERE id = ? AND title IS NULL"
      );
      const result = stmt.run(title, now, chatId);
      return result.changes > 0;
    },

    updateChatTimestamp(chatId) {
      const now = Date.now();
      const stmt = db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?");
      stmt.run(now, chatId);
    },

    updateChatTimestampTo(chatId, timestamp) {
      const stmt = db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?");
      stmt.run(timestamp, chatId);
    },

    updateChatModelSettings(chatId, userId, model, effort = null, type = "text") {
      const stmt = db.prepare(
        type === "image"
          ? `UPDATE chats SET last_image_model = ?, image_complexity = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`
          : `UPDATE chats SET last_model = ?, reasoning_effort = ?
             WHERE id = ? AND user_id = ? AND deleted_at IS NULL`
      );
      stmt.run(model, effort, chatId, userId);
    },

    softDeleteChatByUser(chatId, userId) {
      const now = Date.now();
      const stmt = db.prepare(
        "UPDATE chats SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?"
      );
      const result = stmt.run(now, now, chatId, userId);
      return result.changes > 0;
    },

    pinChat(chatId, userId) {
      const now = Date.now();
      const stmt = db.prepare(
        "UPDATE chats SET pinned_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL"
      );
      const result = stmt.run(now, now, chatId, userId);
      return result.changes > 0;
    },

    unpinChat(chatId, userId) {
      const now = Date.now();
      const stmt = db.prepare(
        "UPDATE chats SET pinned_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL"
      );
      const result = stmt.run(now, chatId, userId);
      return result.changes > 0;
    },

    archiveChat(chatId, userId) {
      const now = Date.now();
      const stmt = db.prepare(
        "UPDATE chats SET archived_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL"
      );
      const result = stmt.run(now, now, chatId, userId);
      return result.changes > 0;
    },

    unarchiveChat(chatId, userId) {
      const now = Date.now();
      const stmt = db.prepare(
        "UPDATE chats SET archived_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL"
      );
      const result = stmt.run(now, chatId, userId);
      return result.changes > 0;
    },

    // ========================================
    // MESSAGE UTILITIES
    // ========================================,

    createMessage(
      id,
      chatId,
      userId,
      role,
      content,
      model = null,
      fileIds = null,
      metadata = null
    ) {
      const now = Date.now();
      const metadataJson = metadata ? JSON.stringify(metadata) : null;

      // Start transaction for atomicity
      db.transaction(() => {
        // Insert message row (no file_ids column)
        const stmt = db.prepare(`
        INSERT INTO messages (id, chat_id, user_id, role, content, model, metadata, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
        stmt.run(id, chatId, userId, role, content, model, metadataJson, now);

        // Insert junction rows for file associations - one per unique fileId
        if (fileIds && fileIds.length > 0) {
          const insertStmt = db.prepare(
            "INSERT INTO message_files (message_id, file_id, created_at) VALUES (?, ?, ?)"
          );
          for (const fileId of new Set(fileIds)) {
            insertStmt.run(id, fileId, now);
          }
        }
      })();

      return {
        id,
        chat_id: chatId,
        user_id: userId,
        role,
        content,
        model,
        // null when there are no associations, matching how reads return them
        file_ids: fileIds?.length ? fileIds : null,
        metadata,
        created_at: now,
      };
    },

    reviseUserMessage(
      chatId,
      userId,
      messageId,
      { content, fileIds, expectedLastId, expectedLastCreatedAt, expectedCreatedAt, restore }
    ) {
      return db
        .transaction(() => {
          const find = db.prepare(
            "SELECT rowid, role, created_at FROM messages WHERE id = ? AND chat_id = ? AND user_id = ?"
          );
          const target = find.get(messageId, chatId, userId);
          if ((!target && !restore) || (target && target.role !== "user")) return { missing: true };
          const latest = this.getLatestMessage(chatId, userId);
          if (
            (target && target.created_at !== expectedCreatedAt) ||
            latest?.id !== expectedLastId ||
            latest.created_at !== expectedLastCreatedAt
          ) {
            return { conflict: true };
          }
          const files =
            fileIds ?? (target ? getMessageFileIds([messageId])[messageId] : restore.fileIds);
          if (!content.trim() && !files?.length) return { empty: true };
          let boundary = target;
          if (!target && restore.after) {
            boundary = find.get(restore.after.id, chatId, userId);
            if (boundary?.created_at !== restore.after.createdAt) return { conflict: true };
          }
          if (boundary) {
            db.prepare(
              "DELETE FROM messages WHERE chat_id = ? AND user_id = ? AND (created_at, rowid) > (?, ?)"
            ).run(chatId, userId, boundary.created_at, boundary.rowid);
          } else {
            db.prepare("DELETE FROM messages WHERE chat_id = ? AND user_id = ?").run(
              chatId,
              userId
            );
          }
          if (target) {
            db.prepare("UPDATE messages SET content = ?, created_at = ? WHERE id = ?").run(
              content,
              Math.max(Date.now(), target.created_at + 1),
              messageId
            );
            if (fileIds) {
              db.prepare("DELETE FROM message_files WHERE message_id = ?").run(messageId);
              const insert = db.prepare(
                "INSERT INTO message_files (message_id, file_id, created_at) VALUES (?, ?, ?)"
              );
              for (const fileId of new Set(fileIds)) insert.run(messageId, fileId, Date.now());
            }
          } else {
            this.createMessage(
              messageId,
              chatId,
              userId,
              "user",
              content,
              restore.model,
              files,
              restore.metadata
            );
          }
          this.updateChatTimestamp(chatId);
          return { updated: true };
        })
        .immediate();
    },

    deleteMessageByUser(messageId, userId, chatId) {
      const stmt = db.prepare("DELETE FROM messages WHERE id = ? AND user_id = ? AND chat_id = ?");
      const result = stmt.run(messageId, userId, chatId);
      return result.changes > 0;
    },

    deleteMessagesByChat(chatId) {
      const stmt = db.prepare("DELETE FROM messages WHERE chat_id = ?");
      const result = stmt.run(chatId);
      return result.changes;
    },

    getMessageCountByChat(chatId) {
      const stmt = db.prepare("SELECT COUNT(*) as count FROM messages WHERE chat_id = ?");
      const result = stmt.get(chatId);
      return result.count;
    },

    getLatestQuestion(userId) {
      return db
        .query(
          `
        SELECT m.id, m.created_at, m.content FROM messages m
        JOIN chats c ON c.id = m.chat_id AND c.user_id = m.user_id
        WHERE m.user_id = ? AND m.role = 'user'
          AND c.deleted_at IS NULL AND c.archived_at IS NULL
        ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1
      `
        )
        .get(userId);
    },

    getPersonalSuggestion(userId, since, latestMessageId) {
      return db
        .query(
          `
        SELECT s.question, s.prompt FROM user_chat_suggestions s
        JOIN messages m ON m.id = s.message_id AND m.created_at = s.message_created_at
        JOIN chats c ON c.id = m.chat_id AND c.user_id = s.user_id
        WHERE s.user_id = ? AND s.generated_at > ?
          AND (s.question <> '' OR s.message_id = ?)
          AND c.deleted_at IS NULL AND c.archived_at IS NULL
      `
        )
        .get(userId, since, latestMessageId);
    },

    savePersonalSuggestion(userId, message, suggestion) {
      return db
        .query(
          `
        INSERT OR REPLACE INTO user_chat_suggestions
          (user_id, message_id, message_created_at, question, prompt, generated_at)
        SELECT m.user_id, m.id, m.created_at, ?, ?, ? FROM messages m
        JOIN chats c ON c.id = m.chat_id AND c.user_id = m.user_id
        WHERE m.id = ? AND m.user_id = ? AND m.created_at = ?
          AND c.deleted_at IS NULL AND c.archived_at IS NULL
      `
        )
        .run(
          suggestion?.question ?? "",
          suggestion?.prompt ?? "",
          Date.now(),
          message.id,
          userId,
          message.created_at
        ).changes;
    },

    getLatestMessage(chatId, userId) {
      return db
        .prepare(
          "SELECT id, role, created_at FROM messages WHERE chat_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
        )
        .get(chatId, userId);
    },

    getChatsByUserIdPaginated(userId, limit = 50, offset = 0, includeArchived = false) {
      const stmt = db.prepare(`
      SELECT * FROM chats
      WHERE user_id = ? AND deleted_at IS NULL AND folder_id IS NULL ${includeArchived ? "" : "AND archived_at IS NULL"}
      ORDER BY
        CASE WHEN pinned_at IS NOT NULL THEN 0 ELSE 1 END,
        pinned_at DESC,
        updated_at DESC
      LIMIT ? OFFSET ?
    `);
      return stmt.all(userId, limit, offset);
    },

    getMessageTurnPage(chatId, userId, beforeId) {
      const before = beforeId
        ? `AND (created_at, rowid) < (
             SELECT created_at, rowid FROM messages WHERE id = ?3 AND chat_id = ?1 AND user_id = ?2
           )`
        : "";
      const statement = db.query(`
        SELECT * FROM messages WHERE chat_id = ?1 AND user_id = ?2 ${before}
        ORDER BY created_at DESC, rowid DESC
      `);
      const params = beforeId ? [chatId, userId, beforeId] : [chatId, userId];
      const messages = [];
      let turns = 0;
      let nextCursor = null;
      for (const message of statement.iterate(...params)) {
        if (turns === 2) {
          nextCursor = messages.at(-1).id;
          break;
        }
        messages.push(parseMessageMetadata(message));
        if (message.role === "user") turns++;
      }
      return { messages: attachFileIds(messages.reverse()), nextCursor };
    },

    getMessagesByChatAndUserPaginated(chatId, userId, limit = 100, offset = 0, latest = false) {
      const direction = latest ? "DESC" : "ASC";
      const stmt = db.prepare(`
      SELECT * FROM messages
      WHERE chat_id = ? AND user_id = ?
      ORDER BY created_at ${direction}, rowid ${direction}
      LIMIT ? OFFSET ?
    `);
      const messages = stmt.all(chatId, userId, limit, offset);
      if (latest) messages.reverse();
      for (const msg of messages) {
        parseMessageMetadata(msg);
      }
      return attachFileIds(messages);
    },

    purgeSoftDeletedChats(olderThanMs) {
      const cutoff = Date.now() - olderThanMs;
      const stmt = db.prepare("DELETE FROM chats WHERE deleted_at IS NOT NULL AND deleted_at < ?");
      const result = stmt.run(cutoff);
      return result.changes;
    },
  };
}
