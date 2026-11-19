export const migration = {
  id: 17,
  up(database) {
    database.exec(`
      CREATE TABLE openai_daily_model_usage (
        day TEXT NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        last_requested_at INTEGER,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, user_id, model_id)
      );
      CREATE INDEX idx_openai_daily_model_usage_user ON openai_daily_model_usage(user_id);

      CREATE TABLE openai_daily_tool_usage (
        day TEXT NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tool TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        estimated_cost REAL NOT NULL DEFAULT 0,
        has_unpriced_usage INTEGER NOT NULL DEFAULT 0,
        has_estimated_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, user_id, tool)
      );
      CREATE INDEX idx_openai_daily_tool_usage_user ON openai_daily_tool_usage(user_id);

      WITH history AS (
        SELECT m.user_id, m.model AS model_id, m.created_at, m.role,
          CASE WHEN m.role = 'assistant' AND json_valid(m.metadata)
            THEN json_extract(m.metadata, '$.stats.inputTokens') END AS input_tokens,
          CASE WHEN m.role = 'assistant' AND json_valid(m.metadata)
            THEN json_extract(m.metadata, '$.stats.outputTokens') END AS output_tokens
        FROM messages m
        JOIN openai_model_usage u ON u.user_id = m.user_id AND u.model_id = m.model
        WHERE u.is_legacy_image = 0 AND m.role IN ('user', 'assistant')
      ), daily AS (
        SELECT date(created_at / 1000.0, 'unixepoch', '+9 hours') AS day, user_id, model_id,
          MAX(CASE WHEN role = 'user' THEN created_at END) AS last_requested_at,
          SUM(CASE WHEN typeof(input_tokens) = 'integer' AND input_tokens BETWEEN 0 AND 100000000
            THEN input_tokens ELSE 0 END) AS input_tokens,
          SUM(CASE WHEN typeof(output_tokens) = 'integer' AND output_tokens BETWEEN 0 AND 100000000
            THEN output_tokens ELSE 0 END) AS output_tokens
        FROM history GROUP BY day, user_id, model_id
      )
      INSERT INTO openai_daily_model_usage
      SELECT day, user_id, model_id, last_requested_at, input_tokens, output_tokens,
        input_tokens + output_tokens
      FROM daily;

      INSERT INTO openai_daily_model_usage (day, user_id, model_id, last_requested_at)
      SELECT date(last_requested_at / 1000.0, 'unixepoch', '+9 hours'),
        user_id, model_id, last_requested_at
      FROM openai_model_usage WHERE last_requested_at IS NOT NULL
      ON CONFLICT(day, user_id, model_id) DO UPDATE SET last_requested_at = MAX(
        COALESCE(last_requested_at, excluded.last_requested_at), excluded.last_requested_at
      );

      INSERT INTO openai_daily_tool_usage (day, user_id, tool, count, has_unpriced_usage, has_estimated_count)
      SELECT date(created_at / 1000.0, 'unixepoch', '+9 hours'), user_id, 'image', COUNT(*), 1, 1
      FROM files
      WHERE CASE WHEN json_valid(meta) THEN
        json_extract(meta, '$.type') = 'generated' AND json_extract(meta, '$.source') = 'openai'
      END GROUP BY 1, user_id;
    `);
  },
};
