export const migration = {
  id: 15,
  up(database) {
    database.exec(`
      CREATE TABLE openai_model_usage (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        last_requested_at INTEGER,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, model_id)
      );

      WITH openai_models AS (
        SELECT m.model_id FROM models m JOIN providers p ON p.id = m.provider_id
        WHERE p.name = 'openai' AND NOT EXISTS (
          SELECT 1 FROM models other WHERE other.model_id = m.model_id AND other.id != m.id
        )
      ), historical AS (
        SELECT messages.user_id, messages.model, messages.role, messages.created_at,
          CASE WHEN json_valid(messages.metadata) AND messages.role = 'assistant'
            THEN json_extract(messages.metadata, '$.stats.inputTokens') END AS input_tokens,
          CASE WHEN json_valid(messages.metadata) AND messages.role = 'assistant'
            THEN json_extract(messages.metadata, '$.stats.outputTokens') END AS output_tokens
        FROM messages JOIN openai_models ON messages.model = openai_models.model_id
        WHERE messages.role IN ('user', 'assistant')
      ), validated AS (
        SELECT user_id, model, role, created_at,
          CASE WHEN typeof(input_tokens) = 'integer' AND input_tokens BETWEEN 0 AND 100000000
            THEN input_tokens ELSE 0 END AS token_in,
          CASE WHEN typeof(output_tokens) = 'integer' AND output_tokens BETWEEN 0 AND 100000000
            THEN output_tokens ELSE 0 END AS token_out
        FROM historical
      )
      INSERT INTO openai_model_usage
        (user_id, model_id, last_requested_at, input_tokens, output_tokens, total_tokens)
      SELECT user_id, model, MAX(CASE WHEN role = 'user' THEN created_at END),
        SUM(token_in), SUM(token_out), SUM(token_in + token_out)
      FROM validated
      GROUP BY user_id, model;
    `);
  },
};
