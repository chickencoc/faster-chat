import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  createTestApp,
  makeRequest,
  resetDatabase,
  seedAdminUser,
  seedMemberUser,
} from "./helpers.js";
import { dbUtils } from "../lib/db.js";
import { encryptApiKey } from "../lib/encryption.js";
import { issueSlotStart, timeUntilIssueRefresh } from "../lib/chatSuggestions.js";

const issuesPath = "/api/chats/suggestions/issues";
const suggestions = [
  { question: "국내 이슈는?", prompt: "국내 소식을 출처와 함께 알려줘." },
  { question: "해외 이슈는?", prompt: "해외 소식을 출처와 함께 알려줘." },
  { question: "새 AI 카메라의 특징은?", prompt: "새 AI 카메라가 사진 촬영을 어떻게 바꾸나요?" },
];
let app, admin, member, defaultId, originalFetch, requests;

beforeEach(async () => {
  resetDatabase();
  app = createTestApp();
  admin = await seedAdminUser(app);
  member = await seedMemberUser(app, admin.cookie);
  const { encryptedKey, iv, authTag } = encryptApiKey("sk-fixture");
  const provider = dbUtils.createProvider(
    "openai",
    "OpenAI",
    "official",
    null,
    encryptedKey,
    iv,
    authTag
  );
  defaultId = dbUtils.createModel(provider, "gpt-6-luna", "Luna");
  dbUtils.updateModel(defaultId, { isDefault: true });
  requests = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (_, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    const output = [];
    if (request.tools?.length) {
      output.push({
        type: "web_search_call",
        id: "ws",
        status: "completed",
        action: {
          type: "search",
          query: "news",
          sources: [{ type: "url", url: "https://example.com" }],
        },
      });
    }
    output.push({
      type: "message",
      id: "msg",
      role: "assistant",
      content: [{ type: "output_text", text: JSON.stringify(suggestions), annotations: [] }],
    });
    return Response.json({
      id: "resp",
      created_at: Math.floor(Date.now() / 1000),
      output,
      usage: { input_tokens: 10, output_tokens: 12 },
    });
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const issues = async (cookie) => (await makeRequest(app, "GET", issuesPath, { cookie })).json();

test("the personal endpoint is gone and suggestions require a session and default model", async () => {
  expect((await makeRequest(app, "GET", issuesPath)).status).toBe(401);
  expect(
    (await makeRequest(app, "POST", "/api/chats/suggestions/personal", { cookie: admin.cookie }))
      .status
  ).toBe(404);
  dbUtils.updateModel(defaultId, { isDefault: false });
  expect((await issues(admin.cookie)).topics).toEqual([]);
  expect(requests).toHaveLength(0);
});

test("issues use one common search and expire at 04:00 and 16:00 in Korea", async () => {
  for (const hour of ["04", "16"]) {
    const boundary = Date.parse(`2026-12-16T${hour}:00:00+09:00`);
    expect(issueSlotStart(boundary)).toBe(boundary);
    expect(timeUntilIssueRefresh(boundary - 1)).toBe(1);
    expect(timeUntilIssueRefresh(boundary)).toBe(12 * 3600000);
  }
  dbUtils.createChat("a", admin.user.id);
  dbUtils.createMessage("first", "a", admin.user.id, "user", "Do not send my chat");
  dbUtils.setSetting(
    "chat_issue_suggestions",
    JSON.stringify({ slot: issueSlotStart(Date.now()), topics: suggestions.slice(0, 2) })
  );
  const [a, b] = await Promise.all([issues(admin.cookie), issues(member.cookie)]);
  expect(a.topics).toEqual(suggestions);
  expect(b.topics).toEqual(a.topics);
  const prompt = JSON.stringify(requests[0].input);
  expect(prompt).not.toContain("Do not send my chat");
  expect(prompt).toContain("AI·IT");
  expect(prompt).toContain("보안 취약점");
  expect(requests[0]).toMatchObject({
    model: "gpt-6-luna",
    tool_choice: "required",
    tools: [{ type: "web_search" }],
  });
  dbUtils.updateModel(defaultId, { enabled: false });
  expect((await issues(admin.cookie)).topics).toEqual(suggestions);
  expect(requests).toHaveLength(1);
  dbUtils.setSetting("chat_issue_suggestions", JSON.stringify({ slot: 0, topics: suggestions }));
  expect((await issues(admin.cookie)).topics).toEqual([]);
});

test("a technical security story cannot fill the AI/IT slot", async () => {
  const security = { question: "보안 취약점의 영향은?", prompt: "영향을 알려줘." };
  dbUtils.setSetting(
    "chat_issue_suggestions",
    JSON.stringify({
      slot: issueSlotStart(Date.now()),
      topics: [...suggestions.slice(0, 2), security],
    })
  );
  expect((await issues(admin.cookie)).topics).toEqual(suggestions);
  expect(requests).toHaveLength(1);
});

test("a response without a web search cannot populate the shared issue cache", async () => {
  globalThis.fetch = async () =>
    Response.json({
      id: "no-search",
      created_at: Math.floor(Date.now() / 1000),
      output: [
        {
          type: "message",
          id: "msg",
          role: "assistant",
          content: [{ type: "output_text", text: JSON.stringify(suggestions), annotations: [] }],
        },
      ],
      usage: { input_tokens: 10, output_tokens: 12 },
    });
  expect((await issues(admin.cookie)).topics).toEqual([]);
  expect(dbUtils.getSetting("chat_issue_suggestions")).toBeNull();
});
