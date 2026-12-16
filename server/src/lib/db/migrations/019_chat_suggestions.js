export const migration = {
  id: 19,
  up(database) {
    database.exec(`
      CREATE TABLE user_chat_suggestions (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        message_created_at INTEGER NOT NULL,
        question TEXT NOT NULL,
        prompt TEXT NOT NULL,
        generated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_messages_latest_question ON messages(user_id, created_at DESC)
        WHERE role = 'user';
    `);
  },
};
