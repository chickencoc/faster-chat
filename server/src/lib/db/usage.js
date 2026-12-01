import { DB_CONSTANTS } from "@faster-chat/shared";

const KST_OFFSET_MS = 9 * DB_CONSTANTS.MILLISECONDS_PER_HOUR;

function usageDay(timestamp) {
  return new Date(timestamp + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function estimateCost(tokens, price) {
  if (!tokens) return 0;
  return price > 0 ? (tokens * price) / 1_000_000 : null;
}

function estimateModelCost(row) {
  const input = estimateCost(row.input_tokens, row.input_price_per_1m);
  const output = estimateCost(row.output_tokens, row.output_price_per_1m);
  if (input == null || output == null || row.total_tokens > row.input_tokens + row.output_tokens) {
    return null;
  }
  return input + output;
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
  const recordDailyRequest = db.prepare(`
    INSERT INTO openai_daily_model_usage (day, user_id, model_id, last_requested_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(day, user_id, model_id) DO UPDATE SET last_requested_at = MAX(
      COALESCE(last_requested_at, excluded.last_requested_at), excluded.last_requested_at
    )
  `);
  const recordDailyTokens = db.prepare(`
    UPDATE openai_daily_model_usage SET
      input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, total_tokens = total_tokens + ?
    WHERE day = ? AND user_id = ? AND model_id = ?
  `);
  const updateToolTotals = `DO UPDATE SET
      count = count + excluded.count,
      estimated_cost = estimated_cost + excluded.estimated_cost,
      has_unpriced_usage = MAX(has_unpriced_usage, excluded.has_unpriced_usage),
      has_estimated_count = MAX(has_estimated_count, excluded.has_estimated_count)`;
  const recordToolUsage = db.prepare(`
    INSERT INTO openai_tool_usage
      (user_id, tool, count, estimated_cost, has_unpriced_usage, has_estimated_count)
    SELECT id, ?, ?, ?, ?, ? FROM users WHERE id = ?
    ON CONFLICT(user_id, tool) ${updateToolTotals}
  `);
  const recordDailyToolUsage = db.prepare(`
    INSERT INTO openai_daily_tool_usage
      (day, user_id, tool, count, estimated_cost, has_unpriced_usage, has_estimated_count)
    SELECT ?, id, ?, ?, ?, ?, ? FROM users WHERE id = ?
    ON CONFLICT(day, user_id, tool) ${updateToolTotals}
  `);
  const getToolUsage = db.prepare("SELECT * FROM openai_tool_usage");
  const getDailyToolUsage = db.prepare(`
    SELECT user_id, tool, SUM(count) AS count, SUM(estimated_cost) AS estimated_cost,
      MAX(has_unpriced_usage) AS has_unpriced_usage, MAX(has_estimated_count) AS has_estimated_count
    FROM openai_daily_tool_usage WHERE day BETWEEN ? AND ? GROUP BY user_id, tool
  `);
  const getTrackingStart = db.prepare("SELECT applied_at FROM schema_migrations WHERE id = 17");
  const getAccountToolCost = db.prepare(`
    SELECT COALESCE(SUM(estimated_cost), 0) AS cost, MAX(has_unpriced_usage) AS incomplete
    FROM openai_tool_usage WHERE user_id = ? AND tool IN ('image', 'webSearch')
  `);
  const getRecentAccountModelTotals = db.prepare(`
    SELECT model_id, SUM(total_tokens) AS total_tokens FROM openai_daily_model_usage
    WHERE user_id = ? AND day BETWEEN ? AND ? AND total_tokens > 0
    GROUP BY model_id ORDER BY total_tokens DESC, model_id
  `);
  function prepareUsageQuery(source, where = "") {
    return db.prepare(`
    WITH usage AS (${source}), prices AS (
      SELECT m.model_id, md.input_price_per_1m, md.output_price_per_1m
      FROM providers p
      JOIN models m ON m.provider_id = p.id
      JOIN model_metadata md ON md.model_id = m.id
      WHERE p.name = 'openai'
    )
    SELECT u.id, u.username, usage.model_id, usage.last_requested_at, usage.input_tokens,
      usage.output_tokens, usage.total_tokens, usage.is_legacy_image,
      prices.input_price_per_1m, prices.output_price_per_1m
    FROM users u
    LEFT JOIN usage ON usage.user_id = u.id
    LEFT JOIN prices ON prices.model_id = usage.model_id
    ${where}
    ORDER BY u.created_at DESC, u.id DESC, usage.total_tokens DESC, usage.model_id
  `);
  }
  const allTimeSource = "SELECT * FROM openai_model_usage";
  const getUsage = prepareUsageQuery(allTimeSource);
  const getAccountModelTotals = prepareUsageQuery(
    allTimeSource,
    "WHERE u.id = ? AND usage.is_legacy_image = 0 AND usage.total_tokens > 0"
  );
  const getDailyUsage = prepareUsageQuery(`
    SELECT user_id, model_id, MAX(last_requested_at) AS last_requested_at,
      SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
      SUM(total_tokens) AS total_tokens, 0 AS is_legacy_image
    FROM openai_daily_model_usage WHERE day BETWEEN ? AND ? GROUP BY user_id, model_id
  `);

  return {
    getAccountTokenUsage(userId, now = Date.now()) {
      const start = usageDay(now - 6 * DB_CONSTANTS.MILLISECONDS_PER_DAY);
      const end = usageDay(now);
      const allTime = getAccountModelTotals.all(userId);
      const recent = getRecentAccountModelTotals.all(userId, start, end);
      function summarize(rows) {
        return {
          totalTokens: rows.reduce((total, row) => total + row.total_tokens, 0),
          mostUsedModel: rows[0]?.model_id ?? null,
        };
      }
      const toolCost = getAccountToolCost.get(userId);
      const modelCosts = allTime.map(estimateModelCost);
      const knownCost = modelCosts.reduce((sum, cost) => sum + (cost ?? 0), toolCost.cost);
      const hasUnpricedUsage = !!toolCost.incomplete || modelCosts.includes(null);
      return {
        allTime: {
          ...summarize(allTime),
          estimatedCost: hasUnpricedUsage && knownCost === 0 ? null : knownCost,
          hasUnpricedUsage,
        },
        lastWeek: summarize(recent),
      };
    },

    recordOpenAIChatRequest: db.transaction((userId, modelId, requestedAt) => {
      recordRequest.run(userId, modelId, requestedAt);
      recordDailyRequest.run(usageDay(requestedAt), userId, modelId, requestedAt);
    }),

    addOpenAIUsage: db.transaction((userId, modelId, usage, requestedAt) => {
      const input = tokenCount(usage?.inputTokens);
      const output = tokenCount(usage?.outputTokens);
      const total = tokenCount(usage?.totalTokens) || input + output;
      if (!total) return;
      recordTokens.run(input, output, total, userId, modelId);
      recordDailyTokens.run(input, output, total, usageDay(requestedAt), userId, modelId);
    }),

    addOpenAIToolUsage: db.transaction(
      (userId, requestedAt, tool, count, estimatedCost, estimatedCount = false) => {
        const args = [
          tool,
          count,
          estimatedCost ?? 0,
          +(estimatedCost == null),
          +estimatedCount,
          userId,
        ];
        recordToolUsage.run(...args);
        recordDailyToolUsage.run(usageDay(requestedAt), ...args);
      }
    ),

    getOpenAIUsageByUser(range) {
      const modelRows = range ? getDailyUsage.all(range.start, range.end) : getUsage.all();
      const toolRows = range ? getDailyToolUsage.all(range.start, range.end) : getToolUsage.all();
      const users = new Map();
      for (const row of modelRows) {
        if (!users.has(row.id)) {
          users.set(row.id, {
            id: row.id,
            username: row.username,
            lastChatAt: null,
            totalTokens: 0,
            models: [],
            tools: {
              image: { count: 0, estimatedCost: 0 },
              webSearch: { count: 0, estimatedCost: 0 },
            },
          });
        }
        const user = users.get(row.id);
        if (row.last_requested_at > user.lastChatAt) user.lastChatAt = row.last_requested_at;
        if (!row.total_tokens || row.is_legacy_image) continue;

        user.totalTokens += row.total_tokens;
        user.models.push({
          model: row.model_id,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          totalTokens: row.total_tokens,
          estimatedCost: estimateModelCost(row),
        });
      }
      for (const row of toolRows) {
        const user = users.get(row.user_id);
        if (!user) continue;
        user.tools[row.tool] = {
          count: row.count,
          estimatedCost: row.estimated_cost,
          hasUnpricedUsage: !!row.has_unpriced_usage,
          hasEstimatedCount: !!row.has_estimated_count,
        };
      }
      return [...users.values()];
    },

    getOpenAIUsageForRange(range) {
      return {
        users: this.getOpenAIUsageByUser(range),
        includesHistoricalUsage: range.start <= usageDay(getTrackingStart.get().applied_at),
      };
    },
  };
}
