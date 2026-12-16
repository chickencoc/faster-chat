export const migration = {
  id: 22,
  up(database) {
    database.exec(`
      DROP TABLE user_chat_suggestions;
      DROP INDEX idx_messages_latest_question;
    `);
  },
};
