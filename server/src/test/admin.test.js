import { describe, test, expect, beforeAll } from "bun:test";
import { Database } from "bun:sqlite";
import {
  createTestApp,
  resetDatabase,
  seedAdminUser,
  seedMemberUser,
  makeRequest,
  getAuthCookie,
  db,
} from "./helpers.js";
import { dbUtils } from "../lib/db.js";
import { migration as initialSchema } from "../lib/db/migrations/001_initial_schema.js";
import { migration as openAIModelUsage } from "../lib/db/migrations/015_openai_model_usage.js";
import { migration as openAIToolUsage } from "../lib/db/migrations/016_openai_tool_usage.js";
import { migration as openAIDailyUsage } from "../lib/db/migrations/017_openai_daily_usage.js";
import { createUsageUtils } from "../lib/db/usage.js";

test("usage migration backfills OpenAI messages and skips malformed metadata", () => {
  using database = new Database(":memory:");
  initialSchema.up(database);
  database.exec(`
    INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'member', 'hash', 100);
    INSERT INTO providers (id, name, display_name, provider_type, created_at, updated_at)
      VALUES (1, 'openai', 'OpenAI', 'official', 100, 100), (2, 'local', 'Local', 'local', 100, 100);
    INSERT INTO models (provider_id, model_id, display_name, created_at, updated_at)
      VALUES (1, 'gpt-test', 'GPT', 100, 100), (2, 'local-test', 'Local', 100, 100);
    INSERT INTO chats (id, user_id, created_at, updated_at) VALUES ('c', 1, 100, 500);
    INSERT INTO messages (id, chat_id, user_id, role, content, model, metadata, created_at) VALUES
      ('u', 'c', 1, 'user', 'hello', 'gpt-test', NULL, 200),
      ('a', 'c', 1, 'assistant', 'hello', 'gpt-test', '{"stats":{"inputTokens":70,"outputTokens":30}}', 300),
      ('b', 'c', 1, 'assistant', 'hello', 'gpt-test', 'malformed', 400),
      ('l', 'c', 1, 'assistant', 'hello', 'local-test', '{"stats":{"inputTokens":100}}', 500);
  `);

  openAIModelUsage.up(database);

  expect(database.query("SELECT * FROM openai_model_usage").all()).toEqual([
    {
      user_id: 1,
      model_id: "gpt-test",
      last_requested_at: 200,
      input_tokens: 70,
      output_tokens: 30,
      total_tokens: 100,
    },
  ]);

  database.exec(`
    INSERT INTO openai_model_usage VALUES (1, 'gpt-image-2.6-flare', 600, 200, 5000, 5200);
    INSERT INTO files (id, user_id, filename, stored_filename, path, size, meta, created_at) VALUES
      ('f', 1, 'image.png', 'f.png', 'f.png', 100, '{"type":"generated","source":"openai"}', 700),
      ('g', 1, 'image.png', 'g.png', 'g.png', 100, '{"type":"generated","source":"google"}', 800);
  `);
  openAIToolUsage.up(database);
  database.exec(
    "CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)"
  );
  openAIDailyUsage.up(database);
  const usage = createUsageUtils({ db: database });
  const [user] = usage.getOpenAIUsageByUser();
  expect(user).toMatchObject({
    totalTokens: 100,
    lastChatAt: 600,
    tools: { image: { count: 1, hasUnpricedUsage: true, hasEstimatedCount: true } },
  });
  expect(user.models.map(({ model }) => model)).toEqual(["gpt-test"]);
  expect(
    database.query("SELECT total_tokens FROM openai_model_usage WHERE is_legacy_image = 1").get()
  ).toEqual({ total_tokens: 5200 });
  const [dailyUser] = usage.getOpenAIUsageByUser({ start: "1970-01-01", end: "1970-01-01" });
  expect(dailyUser).toEqual(user);
});

describe("admin routes", () => {
  let app, adminCookie, memberCookie, adminUser, memberUser;

  beforeAll(async () => {
    resetDatabase();
    app = createTestApp();
    const admin = await seedAdminUser(app);
    adminCookie = admin.cookie;
    adminUser = admin.user;
    const member = await seedMemberUser(app, adminCookie);
    memberCookie = member.cookie;
    memberUser = member.user;
  });

  describe("access control", () => {
    test("GET /api/admin/users returns 401 without session", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/users");
      expect(res.status).toBe(401);
    });

    test("GET /api/admin/users returns 403 for member", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/users", { cookie: memberCookie });
      expect(res.status).toBe(403);
    });

    test("POST /api/admin/users returns 401 without session", async () => {
      const res = await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "x", password: "x", role: "member" },
      });
      expect(res.status).toBe(401);
    });

    test("POST /api/admin/users returns 403 for member", async () => {
      const res = await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "x", password: "x", role: "member" },
        cookie: memberCookie,
      });
      expect(res.status).toBe(403);
    });

    test("GET /api/admin/audit-log returns 401 without session", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/audit-log");
      expect(res.status).toBe(401);
    });

    test("GET /api/admin/audit-log returns 403 for member", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/audit-log", { cookie: memberCookie });
      expect(res.status).toBe(403);
    });

    test("DELETE /api/admin/chats/purge returns 401 without session", async () => {
      const res = await makeRequest(app, "DELETE", "/api/admin/chats/purge");
      expect(res.status).toBe(401);
    });

    test("DELETE /api/admin/chats/purge returns 403 for member", async () => {
      const res = await makeRequest(app, "DELETE", "/api/admin/chats/purge", {
        cookie: memberCookie,
      });
      expect(res.status).toBe(403);
    });
  });

  describe("GET /api/admin/users", () => {
    test("returns all users for admin", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/users", { cookie: adminCookie });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.users)).toBe(true);
      expect(data.users.length).toBeGreaterThanOrEqual(2);
      const usernames = data.users.map((u) => u.username);
      expect(usernames).toContain("admin");
      expect(usernames).toContain("member");
    });

    test("registration sets last_active", async () => {
      // admin was created via register (seedAdminUser), which opens a session
      const res = await makeRequest(app, "GET", "/api/admin/users", { cookie: adminCookie });
      const data = await res.json();
      const admin = data.users.find((u) => u.username === "admin");
      expect(admin).toBeDefined();
      expect(typeof admin.last_active).toBe("number");
      expect(admin.last_active).toBeGreaterThan(0);
    });

    test("login sets last_active", async () => {
      await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "loginuser", password: "login123", role: "member" },
        cookie: adminCookie,
      });
      await getAuthCookie(app, { username: "loginuser", password: "login123" });
      const res = await makeRequest(app, "GET", "/api/admin/users", { cookie: adminCookie });
      const data = await res.json();
      const user = data.users.find((u) => u.username === "loginuser");
      expect(typeof user.last_active).toBe("number");
      expect(user.last_active).toBeGreaterThan(0);
    });

    test("reports null last_active for users who have never logged in", async () => {
      await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "neverlogged", password: "never123", role: "member" },
        cookie: adminCookie,
      });
      const res = await makeRequest(app, "GET", "/api/admin/users", { cookie: adminCookie });
      const data = await res.json();
      const user = data.users.find((u) => u.username === "neverlogged");
      expect(user).toBeDefined();
      expect(user.last_active).toBeNull();
    });

    test("login refreshes last_active to the most recent login", async () => {
      await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "refreshuser", password: "refresh123", role: "member" },
        cookie: adminCookie,
      });
      const login = () => getAuthCookie(app, { username: "refreshuser", password: "refresh123" });
      const readLastActive = async () => {
        const res = await makeRequest(app, "GET", "/api/admin/users", { cookie: adminCookie });
        const data = await res.json();
        return data.users.find((u) => u.username === "refreshuser").last_active;
      };

      await login();
      const first = await readLastActive();
      await new Promise((r) => setTimeout(r, 10));
      await login();
      const second = await readLastActive();

      expect(second).toBeGreaterThan(first);
    });
  });

  test("GET /api/admin/usage restricts access and reports OpenAI token totals by user", async () => {
    const getUsage = (cookie) => makeRequest(app, "GET", "/api/admin/usage", { cookie });
    expect((await getUsage()).status).toBe(401);
    expect((await getUsage(memberCookie)).status).toBe(403);

    const openAI = dbUtils.createProvider("openai", "OpenAI", "official", null, null, null, null);
    const pricedModel = dbUtils.createModel(openAI, "gpt-priced", "Priced");
    dbUtils.setModelMetadata(pricedModel, { inputPrice: 2, outputPrice: 8 });
    dbUtils.recordOpenAIChatRequest(memberUser.id, "gpt-priced", 2000);
    dbUtils.recordOpenAIChatRequest(memberUser.id, "gpt-priced", 1000);
    dbUtils.addOpenAIUsage(
      memberUser.id,
      "gpt-priced",
      { inputTokens: 800, outputTokens: 200 },
      2000
    );
    dbUtils.recordOpenAIChatRequest(memberUser.id, "gpt-unpriced", 3000);
    dbUtils.addOpenAIUsage(
      memberUser.id,
      "gpt-unpriced",
      { inputTokens: 250, outputTokens: 50 },
      3000
    );
    dbUtils.recordOpenAIChatRequest(memberUser.id, "gpt-in-flight", 4000);

    const { users } = await (await getUsage(adminCookie)).json();
    expect(users.find((user) => user.id === adminUser.id)).toMatchObject({
      lastChatAt: null,
      totalTokens: 0,
      models: [],
    });
    const member = users.find((user) => user.id === memberUser.id);
    expect(member.lastChatAt).toBe(4000);
    expect(member.totalTokens).toBe(1300);
    expect(member.models).toEqual([
      {
        model: "gpt-priced",
        inputTokens: 800,
        outputTokens: 200,
        totalTokens: 1000,
        estimatedCost: 0.0032,
      },
      {
        model: "gpt-unpriced",
        inputTokens: 250,
        outputTokens: 50,
        totalTokens: 300,
        estimatedCost: null,
      },
    ]);
    expect(
      db
        .query("SELECT last_requested_at FROM openai_model_usage WHERE model_id = ?")
        .get("gpt-priced").last_requested_at
    ).toBe(2000);
  });

  test("GET /api/admin/usage filters tokens, tools and last chat by inclusive KST dates", async () => {
    const getUsage = (query) =>
      makeRequest(app, "GET", `/api/admin/usage?${query}`, { cookie: adminCookie });
    const providerId =
      dbUtils.getProviderByName("openai")?.id ??
      dbUtils.createProvider("openai", "OpenAI", "official", null, null, null, null);
    const modelId = "gpt-date-test";
    dbUtils.setModelMetadata(dbUtils.createModel(providerId, modelId, "Date test"), {
      inputPrice: 2,
    });
    const start = Date.parse("2026-10-31T15:00:00Z");
    const end = Date.parse("2026-11-02T15:00:00Z");
    for (const [timestamp, tokens] of [
      [start - 1, 1000],
      [start, 10],
      [end - 1, 20],
      [end, 2000],
    ]) {
      dbUtils.recordOpenAIChatRequest(memberUser.id, modelId, timestamp);
      dbUtils.addOpenAIUsage(memberUser.id, modelId, { inputTokens: tokens }, timestamp);
      dbUtils.addOpenAIToolUsage(memberUser.id, timestamp, "image", tokens, 0.04);
      dbUtils.addOpenAIToolUsage(memberUser.id, timestamp, "webSearch", tokens, 0.01);
    }

    const result = await getUsage("start=2026-11-01&end=2026-11-02");
    expect(result.status).toBe(200);
    const { users } = await result.json();
    expect(users.find((user) => user.id === memberUser.id)).toMatchObject({
      totalTokens: 30,
      lastChatAt: end - 1,
      models: [{ model: modelId, inputTokens: 30, estimatedCost: 0.00006 }],
      tools: {
        image: { count: 30, estimatedCost: 0.08 },
        webSearch: { count: 30, estimatedCost: 0.02 },
      },
    });
    expect((await getUsage("start=2026-11-03&end=2026-11-02")).status).toBe(400);
    expect((await getUsage("start=2026-02-30&end=2026-11-02")).status).toBe(400);
    expect((await getUsage("start=2026-11-01")).status).toBe(400);
  });

  describe("POST /api/admin/users", () => {
    test("creates new user with specified role", async () => {
      const res = await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "newuser", password: "newpassword123", role: "member" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.user.username).toBe("newuser");
      expect(data.user.role).toBe("member");
      expect(data.user.id).toBeDefined();
    });

    test("duplicate username returns 400", async () => {
      const res = await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "member", password: "anotherpassword123", role: "member" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("already exists");
    });

    test("invalid role returns 400", async () => {
      const res = await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "badrole", password: "password12345", role: "superadmin" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
    });
  });

  describe("PUT /api/admin/users/:id/role", () => {
    test("changes user role", async () => {
      const res = await makeRequest(app, "PUT", `/api/admin/users/${memberUser.id}/role`, {
        body: { role: "readonly" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.user.role).toBe("readonly");
      expect(data.user.id).toBe(memberUser.id);
    });

    test("prevents self-demotion", async () => {
      const res = await makeRequest(app, "PUT", `/api/admin/users/${adminUser.id}/role`, {
        body: { role: "member" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("own role");
    });

    test("non-existent user returns 404", async () => {
      const res = await makeRequest(app, "PUT", "/api/admin/users/99999/role", {
        body: { role: "member" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(404);
    });

    test("invalid role returns 400", async () => {
      const res = await makeRequest(app, "PUT", `/api/admin/users/${memberUser.id}/role`, {
        body: { role: "godmode" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
    });
  });

  describe("PUT /api/admin/users/:id/password", () => {
    test("resets password (admin only)", async () => {
      const res = await makeRequest(app, "PUT", `/api/admin/users/${memberUser.id}/password`, {
        body: { password: "resetpassword123" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });

    test("non-existent user returns 404", async () => {
      const res = await makeRequest(app, "PUT", "/api/admin/users/99999/password", {
        body: { password: "resetpassword123" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(404);
    });

    test("short password returns 400", async () => {
      const res = await makeRequest(app, "PUT", `/api/admin/users/${memberUser.id}/password`, {
        body: { password: "short" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
    });
  });

  describe("DELETE /api/admin/users/:id", () => {
    let expendableUserId;

    beforeAll(async () => {
      const res = await makeRequest(app, "POST", "/api/admin/users", {
        body: { username: "expendable", password: "expendable123", role: "member" },
        cookie: adminCookie,
      });
      const data = await res.json();
      expendableUserId = data.user.id;
    });

    test("deletes user", async () => {
      const res = await makeRequest(app, "DELETE", `/api/admin/users/${expendableUserId}`, {
        cookie: adminCookie,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });

    test("prevents self-deletion", async () => {
      const res = await makeRequest(app, "DELETE", `/api/admin/users/${adminUser.id}`, {
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("own account");
    });

    test("non-existent user returns 404", async () => {
      const res = await makeRequest(app, "DELETE", "/api/admin/users/99999", {
        cookie: adminCookie,
      });
      expect(res.status).toBe(404);
    });
  });

  describe("GET /api/admin/audit-log", () => {
    test("returns audit entries array", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/audit-log", { cookie: adminCookie });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.logs)).toBe(true);
      expect(data.logs.length).toBeGreaterThan(0);
    });

    test("contains user_created entries from seeded users", async () => {
      const res = await makeRequest(app, "GET", "/api/admin/audit-log", { cookie: adminCookie });
      const data = await res.json();
      const actions = data.logs.map((l) => l.action);
      expect(actions).toContain("user_created");
    });
  });

  describe("DELETE /api/admin/chats/purge", () => {
    test("returns purge count", async () => {
      const res = await makeRequest(app, "DELETE", "/api/admin/chats/purge?days=30", {
        cookie: adminCookie,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(typeof data.purged).toBe("number");
    });
  });
});
