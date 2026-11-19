export const migration = {
  id: 16,
  up(database) {
    database.exec(`
      CREATE TABLE openai_tool_usage (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tool TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        estimated_cost REAL NOT NULL DEFAULT 0,
        has_unpriced_usage INTEGER NOT NULL DEFAULT 0,
        has_estimated_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, tool)
      );

      ALTER TABLE openai_model_usage ADD COLUMN is_legacy_image INTEGER NOT NULL DEFAULT 0;
      UPDATE openai_model_usage SET is_legacy_image = 1
      WHERE model_id GLOB 'gpt-image-*' OR model_id GLOB 'dall-e-*'
        OR model_id = 'chatgpt-image-latest'
        OR model_id IN (
          SELECT m.model_id FROM models m JOIN providers p ON p.id = m.provider_id
          WHERE p.name = 'openai' AND m.model_type = 'image'
        );

      INSERT INTO openai_tool_usage (user_id, tool, count, has_unpriced_usage, has_estimated_count)
      SELECT user_id, 'image', SUM(image_count), 1, 1 FROM (
        SELECT user_id, COUNT(*) AS image_count FROM files
        WHERE CASE WHEN json_valid(meta) THEN
          json_extract(meta, '$.type') = 'generated' AND json_extract(meta, '$.source') = 'openai'
        END GROUP BY user_id
        UNION ALL
        SELECT user_id, 0 FROM openai_model_usage WHERE is_legacy_image = 1 AND total_tokens > 0
      ) GROUP BY user_id;
    `);
  },
};
