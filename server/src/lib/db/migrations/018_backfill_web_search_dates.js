export const migration = {
  id: 18,
  up(database) {
    const days = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"];
    const missing = database
      .query(
        `
        SELECT t.user_id, t.count - COALESCE(d.count, 0) AS count,
          MAX(0, t.estimated_cost - COALESCE(d.estimated_cost, 0)) AS estimated_cost,
          t.has_unpriced_usage
        FROM openai_tool_usage t
        LEFT JOIN (
          SELECT user_id, SUM(count) AS count, SUM(estimated_cost) AS estimated_cost
          FROM openai_daily_tool_usage WHERE tool = 'webSearch' GROUP BY user_id
        ) d ON d.user_id = t.user_id
        WHERE t.tool = 'webSearch' AND t.count > COALESCE(d.count, 0)
        ORDER BY t.user_id
      `
      )
      .all();
    const insert = database.prepare(`
      INSERT INTO openai_daily_tool_usage
        (day, user_id, tool, count, estimated_cost, has_unpriced_usage, has_estimated_count)
      VALUES (?, ?, 'webSearch', ?, ?, ?, 1)
      ON CONFLICT(day, user_id, tool) DO UPDATE SET
        count = count + excluded.count,
        estimated_cost = estimated_cost + excluded.estimated_cost,
        has_unpriced_usage = MAX(has_unpriced_usage, excluded.has_unpriced_usage),
        has_estimated_count = 1
    `);
    let dayOffset = 0;
    for (const usage of missing) {
      const perDay = Math.floor(usage.count / days.length);
      const remainder = usage.count % days.length;
      for (let index = 0; index < days.length; index++) {
        const count = perDay + (index < remainder ? 1 : 0);
        if (!count) continue;
        insert.run(
          days[(dayOffset + index) % days.length],
          usage.user_id,
          count,
          (usage.estimated_cost * count) / usage.count,
          usage.has_unpriced_usage
        );
      }
      dayOffset = (dayOffset + remainder) % days.length;
    }
  },
};
