import { describe, test, expect, beforeAll } from "bun:test";
import {
  createTestApp,
  resetDatabase,
  seedAdminUser,
  seedMemberUser,
  makeRequest,
} from "./helpers.js";
import { dbUtils } from "../lib/db.js";

describe("settings routes", () => {
  let app, adminCookie, memberCookie, adminId, memberId;

  beforeAll(async () => {
    resetDatabase();
    app = createTestApp();
    const admin = await seedAdminUser(app);
    adminCookie = admin.cookie;
    adminId = admin.user.id;
    const member = await seedMemberUser(app, adminCookie);
    memberCookie = member.cookie;
    memberId = member.user.id;
  });

  test("reports all-time and weekly usage for the authenticated account only", async () => {
    const now = Date.now();
    const entries = [
      [memberId, "older-model", 100, now - 7 * 86400000],
      [memberId, "recent-model", 30, now - 6 * 86400000],
      [memberId, "recent-model", 20, now],
      [adminId, "admin-only-model", 1000, now],
    ];
    for (const [userId, model, tokens, date] of entries) {
      dbUtils.recordOpenAIChatRequest(userId, model, date);
      dbUtils.addOpenAIUsage(userId, model, { totalTokens: tokens }, date);
    }
    expect((await makeRequest(app, "GET", "/api/settings/usage")).status).toBe(401);
    const res = await makeRequest(app, "GET", "/api/settings/usage", { cookie: memberCookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      allTime: {
        totalTokens: 150,
        mostUsedModel: "older-model",
        estimatedCost: null,
        hasUnpricedUsage: true,
      },
      lastWeek: { totalTokens: 50, mostUsedModel: "recent-model" },
    });
  });

  test("estimates the signed-in account's lifetime model and tool costs, including partial totals", async () => {
    const account = dbUtils.createUser("usage-cost-test", "unused");
    const cookie = `session=${dbUtils.createSession(account).sessionId}`;
    const read = async () => {
      const res = await makeRequest(app, "GET", "/api/settings/usage", { cookie });
      expect(res.status).toBe(200);
      return (await res.json()).allTime;
    };
    const older = Date.now() - 14 * 86400000;
    const provider = dbUtils.createProvider("openai", "OpenAI", "official", null, null, null, null);
    const model = "priced-model";
    dbUtils.setModelMetadata(dbUtils.createModel(provider, model, "Priced"), {
      inputPrice: 2,
      outputPrice: 8,
    });
    dbUtils.recordOpenAIChatRequest(adminId, model, older);
    dbUtils.addOpenAIUsage(adminId, model, { inputTokens: 1000000 }, older);
    dbUtils.addOpenAIToolUsage(adminId, older, "webSearch", 100, 1);
    expect(await read()).toMatchObject({ estimatedCost: 0, hasUnpricedUsage: false });

    dbUtils.addOpenAIToolUsage(account, older, "image", 1, 0.23);
    dbUtils.addOpenAIToolUsage(account, older, "webSearch", 2, 0.02);
    expect(await read()).toMatchObject({ estimatedCost: 0.25, hasUnpricedUsage: false });
    dbUtils.recordOpenAIChatRequest(account, model, older);
    dbUtils.addOpenAIUsage(account, model, { inputTokens: 500000, outputTokens: 125000 }, older);
    expect(await read()).toMatchObject({ estimatedCost: 2.25, hasUnpricedUsage: false });

    dbUtils.addOpenAIToolUsage(account, older, "image", 1, null);
    expect(await read()).toMatchObject({ estimatedCost: 2.25, hasUnpricedUsage: true });
  });

  describe("GET /api/settings", () => {
    test("returns 200 with appName and logoIcon (no auth required)", async () => {
      const res = await makeRequest(app, "GET", "/api/settings");
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.appName).toBeDefined();
      expect(data.logoIcon).toBeDefined();
    });
  });

  describe("PUT /api/settings", () => {
    test("returns 401 without auth", async () => {
      const res = await makeRequest(app, "PUT", "/api/settings", {
        body: { appName: "Test App" },
      });
      expect(res.status).toBe(401);
    });

    test("returns 403 for member", async () => {
      const res = await makeRequest(app, "PUT", "/api/settings", {
        body: { appName: "Test App" },
        cookie: memberCookie,
      });
      expect(res.status).toBe(403);
    });

    test("admin updates appName successfully", async () => {
      const res = await makeRequest(app, "PUT", "/api/settings", {
        body: { appName: "Updated App" },
        cookie: adminCookie,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.appName).toBe("Updated App");
    });

    test("empty object returns 400", async () => {
      const res = await makeRequest(app, "PUT", "/api/settings", {
        body: {},
        cookie: adminCookie,
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("No valid settings to update");
    });
  });

  describe("GET /api/settings/web-search", () => {
    test("returns 401 without auth", async () => {
      const res = await makeRequest(app, "GET", "/api/settings/web-search");
      expect(res.status).toBe(401);
    });

    test("returns 403 for member", async () => {
      const res = await makeRequest(app, "GET", "/api/settings/web-search", {
        cookie: memberCookie,
      });
      expect(res.status).toBe(403);
    });

    test("admin gets response with apiKey field", async () => {
      const res = await makeRequest(app, "GET", "/api/settings/web-search", {
        cookie: adminCookie,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect("apiKey" in data).toBe(true);
    });
  });

  describe("PUT /api/settings/web-search", () => {
    test("returns 401 without auth", async () => {
      const res = await makeRequest(app, "PUT", "/api/settings/web-search", {
        body: { apiKey: "BSA_test_key_1234567890" },
      });
      expect(res.status).toBe(401);
    });

    test("admin sets key, subsequent GET returns masked key", async () => {
      const putRes = await makeRequest(app, "PUT", "/api/settings/web-search", {
        body: { apiKey: "BSA_test_key_1234567890" },
        cookie: adminCookie,
      });
      expect(putRes.status).toBe(200);
      const putData = await putRes.json();
      expect(putData.success).toBe(true);

      const getRes = await makeRequest(app, "GET", "/api/settings/web-search", {
        cookie: adminCookie,
      });
      expect(getRes.status).toBe(200);
      const getData = await getRes.json();
      expect(getData.apiKey).toContain("••••");
      expect(getData.apiKey).toContain("7890");
    });
  });
});
