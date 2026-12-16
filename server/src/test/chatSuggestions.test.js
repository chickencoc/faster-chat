import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  createTestApp,
  makeRequest,
  resetDatabase,
  seedAdminUser,
  seedMemberUser,
} from "./helpers.js";
import db, { dbUtils } from "../lib/db.js";
import { encryptApiKey } from "../lib/encryption.js";
import { issueSlotStart, timeUntilIssueRefresh } from "../lib/chatSuggestions.js";

const personalPath = "/api/chats/suggestions/personal";
const issuesPath = "/api/chats/suggestions/issues";
const suggestions = [
  { question: "국내 이슈는?", prompt: "국내 소식을 출처와 함께 알려줘." },
  { question: "해외 이슈는?", prompt: "해외 소식을 출처와 함께 알려줘." },
];
let app, admin, member, defaultId, originalFetch, requests, personalTopics;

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
  personalTopics = [{ question: "후속 질문", prompt: "다음 단계는?" }];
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
    const topics = output.length ? suggestions : personalTopics;
    output.push({
      type: "message",
      id: "msg",
      role: "assistant",
      content: [{ type: "output_text", text: JSON.stringify(topics), annotations: [] }],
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

const personal = async (cookie) =>
  (await makeRequest(app, "POST", personalPath, { cookie })).json();
const issues = async (cookie) => (await makeRequest(app, "GET", issuesPath, { cookie })).json();

test("suggestions require a session and an enabled default model, first-time users get only issues", async () => {
  expect((await makeRequest(app, "GET", issuesPath)).status).toBe(401);
  expect((await makeRequest(app, "POST", personalPath)).status).toBe(401);
  expect((await personal(admin.cookie)).suggestion).toBeNull();
  dbUtils.updateModel(defaultId, { isDefault: false });
  dbUtils.createChat("a", admin.user.id);
  dbUtils.createMessage("first", "a", admin.user.id, "user", "First");
  expect((await personal(admin.cookie)).suggestion).toBeNull();
  expect((await issues(admin.cookie)).topics).toEqual([]);
  expect(requests).toHaveLength(0);
});

test("only the owner's latest question is used, with one generation per hour across drafts and tabs", async () => {
  dbUtils.createChat("a", admin.user.id);
  dbUtils.createChat("b", member.user.id);
  dbUtils.createMessage("first", "a", admin.user.id, "user", "Earlier request");
  dbUtils.createMessage("second", "a", admin.user.id, "user", "Latest request");
  dbUtils.createMessage("answer", "a", admin.user.id, "assistant", "Answer");
  dbUtils.createMessage("third", "b", member.user.id, "user", "Someone else's question");
  const [first, next] = await Promise.all([personal(admin.cookie), personal(admin.cookie)]);
  expect(first.suggestion?.prompt).toBe("다음 단계는?");
  expect(next).toEqual(first);
  expect(requests[0].model).toBe("gpt-6-luna");
  expect(JSON.stringify(requests[0].input)).toContain("Latest request");
  expect(JSON.stringify(requests[0].input)).not.toMatch(/Earlier request|Answer|Someone else/);
  dbUtils.createMessage("fourth", "a", admin.user.id, "user", "Follow-up");
  expect(await personal(admin.cookie)).toEqual(first);
  expect(requests).toHaveLength(1);
  db.exec("UPDATE user_chat_suggestions SET generated_at = generated_at - 3600000");
  await personal(admin.cookie);
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1].input)).toContain("Follow-up");
  dbUtils.softDeleteChatByUser("a", admin.user.id);
  expect((await personal(admin.cookie)).suggestion).toBeNull();
});

test("a greeting or empty latest message hides a cached suggestion without calling the model", async () => {
  dbUtils.createChat("a", admin.user.id);
  dbUtils.createMessage(
    "first",
    "a",
    admin.user.id,
    "user",
    "안녕하세요, 리눅스 설치 방법을 알려줘."
  );
  expect((await personal(admin.cookie)).suggestion).toEqual(personalTopics[0]);
  for (const [i, text] of ["안녕하세요! 👋", "뭐야?", "ㅋㅋㅋ", "???", ""].entries()) {
    dbUtils.createMessage("short-" + i, "a", admin.user.id, "user", text);
    expect((await personal(admin.cookie)).suggestion).toBeNull();
  }
  expect(requests).toHaveLength(1);
});

test("an empty personal model result leaves both issues and applies only to the assessed question", async () => {
  dbUtils.createChat("a", admin.user.id);
  dbUtils.createMessage("first", "a", admin.user.id, "user", "그래서 그건 어떻게 된 건데?");
  personalTopics = [];
  expect((await personal(admin.cookie)).suggestion).toBeNull();
  expect((await personal(admin.cookie)).suggestion).toBeNull();
  expect(requests).toHaveLength(1);
  expect((await issues(admin.cookie)).topics).toEqual(suggestions);

  dbUtils.createMessage("next", "a", admin.user.id, "user", "SQLite 백업 방법을 알려줘.");
  personalTopics = [{ question: "백업 검증은?", prompt: "SQLite 백업을 어떻게 검증하나요?" }];
  expect((await personal(admin.cookie)).suggestion).toEqual(personalTopics[0]);
  expect(requests).toHaveLength(3);
});

test("issues use one common search and expire at 04:00 and 16:00 in Korea", async () => {
  for (const hour of ["04", "16"]) {
    const boundary = Date.parse(`2026-12-16T${hour}:00:00+09:00`);
    expect(issueSlotStart(boundary)).toBe(boundary);
    expect(timeUntilIssueRefresh(boundary - 1)).toBe(1);
    expect(timeUntilIssueRefresh(boundary)).toBe(12 * 3600000);
  }
  const [a, b] = await Promise.all([issues(admin.cookie), issues(member.cookie)]);
  expect(a.topics).toEqual(suggestions);
  expect(b.topics).toEqual(a.topics);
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
