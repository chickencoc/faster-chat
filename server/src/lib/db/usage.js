function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function estimateCost(tokens, price) {
  if (!tokens) return 0;
  return price > 0 ? (tokens * price) / 1_000_000 : null;
}

export function createUsageUtils({ db }) {
  const recordRequest = db.prepare(`
    INSERT INTO openai_model_usage (user_id, model_id, last_requested_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, model_id) DO UPDATE SET last_requested_at = MAX(
      COALESCE(last_requested_at, excluded.last_requested_at), excluded.last_requested_at
    )
  `);
  const recordTokens = db.prepare(`
    UPDATE openai_model_usage SET
      input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, total_tokens = total_tokens + ?
    WHERE user_id = ? AND model_id = ?
  `);
  const getUsage = db.prepare(`
    WITH prices AS (
      SELECT m.model_id, md.input_price_per_1m, md.output_price_per_1m
      FROM providers p
      JOIN models m ON m.provider_id = p.id
      JOIN model_metadata md ON md.model_id = m.id
      WHERE p.name = 'openai'
    )
    SELECT u.id, u.username, usage.model_id, usage.last_requested_at, usage.input_tokens,
      usage.output_tokens, usage.total_tokens, prices.input_price_per_1m, prices.output_price_per_1m
    FROM users u
    LEFT JOIN openai_model_usage usage ON usage.user_id = u.id
    LEFT JOIN prices ON prices.model_id = usage.model_id
    ORDER BY u.created_at DESC, u.id DESC, usage.total_tokens DESC, usage.model_id
  `);

  return {
    recordOpenAIChatRequest(userId, modelId, requestedAt) {
      recordRequest.run(userId, modelId, requestedAt);
    },

    addOpenAIUsage(userId, modelId, usage) {
      const input = tokenCount(usage?.inputTokens);
      const output = tokenCount(usage?.outputTokens);
      const total = tokenCount(usage?.totalTokens) || input + output;
      if (total) recordTokens.run(input, output, total, userId, modelId);
    },

    getOpenAIUsageByUser() {
      const users = new Map();
      for (const row of getUsage.all()) {
        if (!users.has(row.id)) {
          users.set(row.id, {
            id: row.id,
            username: row.username,
            lastChatAt: null,
            totalTokens: 0,
            models: [],
          });
        }
        const user = users.get(row.id);
        if (row.last_requested_at > user.lastChatAt) user.lastChatAt = row.last_requested_at;
        if (!row.total_tokens) continue;

        const inputCost = estimateCost(row.input_tokens, row.input_price_per_1m);
        const outputCost = estimateCost(row.output_tokens, row.output_price_per_1m);
        const priced =
          inputCost !== null &&
          outputCost !== null &&
          row.total_tokens <= row.input_tokens + row.output_tokens;
        user.totalTokens += row.total_tokens;
        user.models.push({
          model: row.model_id,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          totalTokens: row.total_tokens,
          estimatedCost: priced ? inputCost + outputCost : null,
        });
      }
      return [...users.values()];
    },
  };
}
