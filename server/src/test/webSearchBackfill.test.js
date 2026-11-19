import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrations } from "../lib/db/migrations/index.js";
import { migration } from "../lib/db/migrations/018_backfill_web_search_dates.js";

test("backfills undated searches evenly, preserves totals, and is safe to repeat", () => {
  using database = new Database(":memory:");
  for (const previous of migrations.filter((item) => item.id < migration.id)) {
    previous.up(database);
  }
  database.exec(`
    INSERT INTO users (id, username, password_hash, created_at) VALUES
      (1, 'first', 'hash', 0), (2, 'second', 'hash', 0), (3, 'third', 'hash', 0),
      (4, 'empty', 'hash', 0), (5, 'already-dated', 'hash', 0);
    INSERT INTO openai_tool_usage (user_id, tool, count, estimated_cost) VALUES
      (1, 'webSearch', 9, 0.09), (2, 'webSearch', 149, 1.49), (3, 'webSearch', 23, 0.23),
      (4, 'webSearch', 0, 0), (5, 'webSearch', 1, 0.01), (1, 'image', 2, 0.2);
    INSERT INTO openai_daily_tool_usage (day, user_id, tool, count, estimated_cost) VALUES
      ('2026-11-20', 1, 'webSearch', 1, 0.01),
      ('2026-11-16', 5, 'webSearch', 1, 0.01), ('2026-11-16', 1, 'image', 2, 0.2);
  `);
  const totals = database.query("SELECT * FROM openai_tool_usage ORDER BY user_id, tool").all();
  const knownRows = database.query("SELECT * FROM openai_daily_tool_usage").all();

  database.transaction(() => migration.up(database))();

  expect(database.query("SELECT * FROM openai_tool_usage ORDER BY user_id, tool").all()).toEqual(
    totals
  );
  for (const row of knownRows) {
    expect(
      database
        .query("SELECT * FROM openai_daily_tool_usage WHERE day = ? AND user_id = ? AND tool = ?")
        .get(row.day, row.user_id, row.tool)
    ).toEqual(row);
  }
  const distributed = database
    .query(
      `
      SELECT day, SUM(count) AS count, SUM(estimated_cost) AS cost,
        MIN(has_estimated_count) AS estimated
      FROM openai_daily_tool_usage WHERE has_estimated_count = 1 GROUP BY day ORDER BY day
    `
    )
    .all();
  expect(distributed.map(({ day, count, estimated }) => ({ day, count, estimated }))).toEqual([
    { day: "2026-11-16", count: 45, estimated: 1 },
    { day: "2026-11-17", count: 45, estimated: 1 },
    { day: "2026-11-18", count: 45, estimated: 1 },
    { day: "2026-11-19", count: 45, estimated: 1 },
  ]);
  for (const row of distributed) expect(row.cost).toBeCloseTo(0.45, 10);
  for (const total of totals.filter((row) => row.tool === "webSearch")) {
    const daily = database
      .query(
        "SELECT COALESCE(SUM(count), 0) AS count, COALESCE(SUM(estimated_cost), 0) AS cost FROM openai_daily_tool_usage WHERE user_id = ? AND tool = 'webSearch'"
      )
      .get(total.user_id);
    expect(daily.count).toBe(total.count);
    expect(daily.cost).toBeCloseTo(total.estimated_cost, 10);
  }
  const rows = database
    .query("SELECT * FROM openai_daily_tool_usage ORDER BY day, user_id, tool")
    .all();
  database.transaction(() => migration.up(database))();
  expect(
    database.query("SELECT * FROM openai_daily_tool_usage ORDER BY day, user_id, tool").all()
  ).toEqual(rows);
});
