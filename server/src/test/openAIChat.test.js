import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { FILE_GENERATION_INSTRUCTION_V2, getSystemPrompt } from "@faster-chat/shared";
import {
  createTestApp,
  resetDatabase,
  seedAdminUser,
  seedMemberUser,
  makeRequest,
} from "./helpers.js";
import { dbUtils } from "../lib/db.js";
import { encryptApiKey } from "../lib/encryption.js";
import { createOpenAIToolUsageTracker } from "../lib/openAIToolUsage.js";

test("counts every in-progress web search item, including repeated IDs", () => {
  const records = [];
  const tracker = createOpenAIToolUsageTracker({
    imageModel: "gpt-image-2.6-flare",
    record: (...args) => records.push(args),
  });
  const search = {
    id: "search",
    type: "web_search_call",
    status: "in_progress",
  };
  const page = { ...search, id: "page" };
  const unfinishedSearch = { ...search, id: "unfinished" };
  const completedOnlySearch = { ...search, id: "completed-only", status: "completed" };
  const image = { id: "image", type: "image_generation_call", result: "fixture" };
  for (const item of [search, page, search, unfinishedSearch, completedOnlySearch]) {
    tracker.onChunk({
      chunk: { type: "raw", rawValue: { type: "response.output_item.added", item } },
    });
  }
  for (const item of [
    { ...search, status: "completed", action: { type: "search" } },
    { ...page, status: "completed", action: { type: "open_page" } },
    completedOnlySearch,
    image,
  ]) {
    tracker.onChunk({
      chunk: { type: "raw", rawValue: { type: "response.output_item.done", item } },
    });
  }
  tracker.finish({
    id: "response",
    output: [completedOnlySearch, image],
    tool_usage: { web_search: { num_requests: 1 } },
  });
  tracker.finish();
  expect(records).toEqual([
    ["webSearch", 4, 0.04, false],
    ["image", 1, null, false],
  ]);
});

test.each([
  ["gpt-6.1-terra", "0"],
  ["gpt-6.1-terra", "1"],
  ["gpt-6.1-sol", "0"],
  ["gpt-6-luna", "0"],
  ["gpt-6.2-sol", "1"],
  ["gpt-6.3-astra", "0"],
])(
  "OpenAI Responses tools and request tracing for %s with OPENAI_DEBUG=%s",
  async (model, debug) => {
    resetDatabase();
    const app = createTestApp();
    const { user, cookie } = await seedAdminUser(app);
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
    dbUtils.createModel(provider, model, model, true, "text");
    dbUtils.createModel(provider, "gpt-image-2.6-flare", "Flare", true, "image");
    dbUtils.createChat("native-tools-chat", user.id);

    const requests = [];
    const logs = [];
    const originalDebug = process.env.OPENAI_DEBUG;
    const originalInfo = console.info;
    const prompt = "1234567890 private prompt";
    const answer = "Hello user private answer";
    const originalFetch = globalThis.fetch;
    process.env.OPENAI_DEBUG = debug;
    console.info = (line) => logs.push(line);
    globalThis.fetch = async (url, init) => {
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer sk-fixture");
      expect(headers.has("x-client-request-id")).toBe(debug === "1");
      requests.push(JSON.parse(init.body));
      const item = { type: "message", id: "msg_1" };
      const reasoning = { type: "reasoning", id: "rs_1" };
      const webSearch = { type: "web_search_call", id: "ws_1", status: "in_progress" };
      const events = [
        { type: "response.output_item.added", output_index: 2, item: webSearch },
        {
          type: "response.output_item.done",
          output_index: 2,
          item: {
            ...webSearch,
            status: "completed",
            action: { type: "search", query: "fixture" },
          },
        },
        { type: "response.output_item.added", item: reasoning, output_index: 0 },
        {
          type: "response.reasoning_summary_text.delta",
          item_id: reasoning.id,
          summary_index: 0,
          delta: "Checked the sources.",
        },
        { type: "response.output_item.done", item: reasoning, output_index: 0 },
        { type: "response.output_item.added", item, output_index: 0 },
        { type: "response.output_text.delta", item_id: item.id, delta: answer },
        {
          type: "response.output_text.annotation.added",
          annotation: {
            type: "url_citation",
            start_index: 0,
            end_index: 5,
            url: "https://example.com/source",
            title: "Example",
          },
        },
        { type: "response.output_item.done", item, output_index: 0 },
        {
          type: "response.completed",
          response: {
            usage: { input_tokens: 1, output_tokens: 1 },
            id: "resp_trace",
            status: "completed",
            output: [
              { type: "image_generation_call", id: "ig_1", result: "fixture" },
              { ...item, content: [{ type: "output_text", text: answer }] },
            ],
            tool_usage: {
              web_search: { num_requests: 2 },
              image_gen: {
                input_tokens: 1200,
                input_tokens_details: { text_tokens: 200, image_tokens: 1000 },
                cached_tokens: 150,
                cached_tokens_details: { cached_text_tokens: 50, cached_image_tokens: 100 },
                output_tokens: 5000,
                output_tokens_details: { image_tokens: 5000, text_tokens: 0 },
              },
            },
          },
        },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "Content-Type": "text/event-stream", "x-request-id": "req_trace" },
      });
    };
    try {
      const response = await makeRequest(app, "POST", "/api/chats/native-tools-chat/completion", {
        cookie,
        body: {
          model,
          reasoningEffort: "xhigh",
          messages: [{ id: "first", role: "user", content: prompt }],
        },
      });
      expect(response.status).toBe(200);
      const stream = await response.text();
      expect(stream).toContain('"type":"source-url"');
      expect(stream).toContain('"type":"reasoning-delta"');
      expect(stream).toContain("Checked the sources.");
      expect(stream).toContain("https://example.com/source");
      expect(stream).not.toContain('"type":"error"');
      if (debug === "1") {
        const entries = logs.map(JSON.parse);
        const byEvent = new Map(entries.map((entry) => [entry.event, entry]));
        expect(byEvent.get("http.request")).toMatchObject({
          promptPreview: "1234567890...",
          authorization: "[API key]",
          path: "/v1/responses",
        });
        expect(byEvent.get("http.headers")).toMatchObject({ status: 200, requestId: "req_trace" });
        expect(byEvent.get("response.progress")).toMatchObject({
          type: "response.output_text.delta",
        });
        expect(byEvent.get("response.finished")).toMatchObject({
          responseId: "resp_trace",
          answerPreview: "Hello user...",
          requestId: "req_trace",
        });
        expect(byEvent.get("chat.saved").generationId).toBe(
          byEvent.get("http.request").generationId
        );
        expect(logs.join("\n")).not.toContain("sk-fixture");
        expect(logs.join("\n")).not.toContain("private");
        expect(logs.join("\n")).not.toContain("Checked the sources.");
      } else {
        expect(logs).toEqual([]);
      }
      expect(requests).toHaveLength(1);
      expect(requests[0].model).toBe(model);
      expect(requests[0].input[0]).toMatchObject({
        role: "developer",
        content: `${getSystemPrompt("default_v2").content}\n\n${FILE_GENERATION_INSTRUCTION_V2}`,
      });
      expect(requests[0].reasoning.effort).toBe("xhigh");
      const chatResponse = await makeRequest(app, "GET", "/api/chats/native-tools-chat", {
        cookie,
      });
      expect(await chatResponse.json()).toMatchObject({
        lastModel: model,
        reasoningEffort: "xhigh",
      });
      expect(requests[0].reasoning.summary).toBe("auto");
      expect(requests[0].tools).toEqual([
        { type: "web_search" },
        { type: "code_interpreter", container: { type: "auto" } },
        {
          type: "image_generation",
          model: "gpt-image-2.6-flare",
          output_format: "png",
          partial_images: 0,
        },
      ]);
      expect(stream).not.toContain("tool_usage");
      const usage = await makeRequest(app, "GET", "/api/admin/usage", { cookie });
      const { users } = await usage.json();
      expect(users[0]).toMatchObject({
        totalTokens: 2,
        tools: {
          image: { count: 1, estimatedCost: 0.1582125 },
          webSearch: { count: 1, estimatedCost: 0.01, hasEstimatedCount: false },
        },
      });
    } finally {
      globalThis.fetch = originalFetch;
      console.info = originalInfo;
      if (originalDebug === undefined) delete process.env.OPENAI_DEBUG;
      else process.env.OPENAI_DEBUG = originalDebug;
    }
  }
);

test("first-message titles prefer the enabled default text model and fall back to the chat model", async () => {
  resetDatabase();
  const app = createTestApp();
  const { cookie } = await seedAdminUser(app);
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
  const defaultId = dbUtils.createModel(provider, "gpt-6-luna", "Luna");
  dbUtils.createModel(provider, "gpt-6.3-astra", "Astra");
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    calls.push(JSON.parse(init.body).model);
    const item = { type: "message", id: "title" };
    const events = [
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_text.delta", item_id: item.id, delta: "Test title" },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 2 } } },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: { "Content-Type": "text/event-stream" },
    });
  };
  try {
    for (const isDefault of [true, false]) {
      dbUtils.updateModel(defaultId, { isDefault });
      const res = await makeRequest(app, "POST", "/api/chats", {
        cookie,
        body: { message: { role: "user", model: "gpt-6.3-astra", content: "First question" } },
      });
      expect((await res.json()).title).toBe("Test title");
    }
    expect(calls).toEqual(["gpt-6-luna", "gpt-6.3-astra"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

describe("background completion", () => {
  const chatId = "background-completion";
  const path = `/api/chats/${chatId}`;
  let app, cookie, memberCookie, providerSignal, finishResponse, originalFetch;
  let originalDebug, originalInfo, logs, sendDelta, providerReady;

  beforeEach(async () => {
    resetDatabase();
    app = createTestApp();
    const admin = await seedAdminUser(app);
    cookie = admin.cookie;
    ({ cookie: memberCookie } = await seedMemberUser(app, cookie));
    dbUtils.createChat(chatId, admin.user.id);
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
    dbUtils.createModel(provider, "gpt-6.1-terra", "GPT-6.1 Terra", true, "text");
    originalDebug = process.env.OPENAI_DEBUG;
    originalInfo = console.info;
    logs = [];
    process.env.OPENAI_DEBUG = "1";
    console.info = (line) => logs.push(JSON.parse(line));
    originalFetch = globalThis.fetch;
    providerReady = Promise.withResolvers();
    globalThis.fetch = async (_url, init) => {
      providerSignal = init.signal;
      const encoder = new TextEncoder();
      const item = { type: "message", id: "msg_1" };
      const body = new ReadableStream({
        start(controller) {
          const send = (event) =>
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          send({ type: "response.output_item.added", item, output_index: 0 });
          sendDelta = (delta) =>
            send({ type: "response.output_text.delta", item_id: item.id, delta });
          finishResponse = (delta = "Saved after leaving the chat.", outputTokens = 7) => {
            sendDelta(delta);
            send({ type: "response.output_item.done", item, output_index: 0 });
            send({
              type: "response.completed",
              response: { usage: { input_tokens: 5, output_tokens: outputTokens } },
            });
            controller.close();
          };
          providerSignal.addEventListener("abort", () => controller.error(providerSignal.reason), {
            once: true,
          });
        },
      });
      providerReady.resolve();
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    };
  });

  test("reopens the current stream with earlier chunks and receives later chunks live", async () => {
    const generationId = crypto.randomUUID();
    const streamPath = `${path}/stream?generationId=${generationId}`;
    const initial = await start(generationId);
    const decoder = new TextDecoder();
    const readUntil = async (reader, text) => {
      let buffer = "";
      while (!buffer.includes(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`Missing ${text} in stream`);
        buffer += decoder.decode(value, { stream: true });
      }
      return buffer;
    };
    const initialReader = initial.body.getReader();
    await readUntil(initialReader, '"type":"start"');
    await providerReady.promise;
    sendDelta(" <thi");
    sendDelta("nk>Thinking</thi");
    sendDelta("nk>");
    sendDelta("Earlier text. ");
    const initialText = await readUntil(initialReader, '"ttftMs":');
    expect(initialText).toContain("Earlier text.");
    const ttftMs = Number(initialText.match(/"ttftMs":(\d+)/)[1]);
    await initialReader.cancel();
    expect((await makeRequest(app, "GET", streamPath, { cookie: memberCookie })).status).toBe(404);
    expect(
      (await makeRequest(app, "GET", `${path}/stream?generationId=stale`, { cookie })).status
    ).toBe(204);

    const resumed = await makeRequest(app, "GET", streamPath, { cookie });
    expect(resumed.status).toBe(200);
    const resumedReader = resumed.body.getReader();
    const replay = await readUntil(resumedReader, '"ttftMs":');
    expect(replay).toContain('"type":"start"');
    expect(replay).toContain("Earlier text.");
    expect(replay).toContain(`"ttftMs":${ttftMs}`);
    expect(replay).not.toContain('"durationMs"');
    sendDelta("Live text. ");
    expect(await readUntil(resumedReader, "Live text.")).toContain('"type":"text-delta"');
    finishResponse("Final text.", 0);
    const end = await readUntil(resumedReader, "[DONE]");
    const finish = end.split("\n").find((line) => line.startsWith('data: {"type":"finish",'));
    const { durationMs } = JSON.parse(finish.slice(6)).messageMetadata.stats;
    expect(durationMs).toBeGreaterThanOrEqual(ttftMs);
    expect((await resumedReader.read()).done).toBe(true);
    const saved = await makeRequest(app, "GET", `${path}/messages?latest=1`, { cookie });
    expect((await saved.json()).messages).toMatchObject([
      {
        content: " <think>Thinking</think>Earlier text. Live text. Final text.",
        metadata: { stats: { ttftMs, durationMs } },
      },
    ]);
    expect((await makeRequest(app, "GET", streamPath, { cookie })).status).toBe(204);
  });

  test("revises a user turn atomically and saves one new reply in its place", async () => {
    const send = (role, content) =>
      makeRequest(app, "POST", `${path}/messages`, { cookie, body: { role, content } }).then((r) =>
        r.json()
      );
    const earlier = await send("user", "Earlier question");
    await send("assistant", "Earlier answer");
    const target = await send("user", "Original question");
    const later = await send("assistant", "Obsolete answer");
    const body = {
      content: "Edited question",
      expectedCreatedAt: target.createdAt,
      expectedLastId: later.id,
      expectedLastCreatedAt: later.createdAt,
    };
    const edit = (cookie, revision) =>
      makeRequest(app, "PATCH", `${path}/messages/${target.id}`, { cookie, body: revision });
    expect((await edit(memberCookie, body)).status).toBe(404);
    expect((await edit(cookie, { ...body, expectedLastId: target.id })).status).toBe(409);
    const revised = await edit(cookie, body);
    expect(revised.status).toBe(200);
    const { messages } = await revised.json();
    expect(messages.map((m) => m.content)).toEqual([
      "Earlier question",
      "Earlier answer",
      "Edited question",
    ]);
    expect(messages[0].id).toBe(earlier.id);
    expect(messages.at(-1).id).toBe(target.id);
    expect((await edit(cookie, body)).status).toBe(409);
    const complete = (history) =>
      makeRequest(app, "POST", `${path}/completion`, {
        cookie,
        body: {
          model: "gpt-6.1-terra",
          replyTo: { id: target.id, createdAt: history.at(-1).createdAt },
          messages: history.map(({ id, role, content }) => ({ id, role, content })),
        },
      });
    expect((await complete([target])).status).toBe(409);
    const response = await complete(messages);
    expect(response.status).toBe(200);
    await providerReady.promise;
    expect((await edit(cookie, body)).status).toBe(409);
    finishResponse("New answer");
    await response.text();
    const history = await makeRequest(app, "GET", `${path}/messages`, { cookie });
    expect((await history.json()).messages.map((m) => m.content)).toEqual([
      "Earlier question",
      "Earlier answer",
      "Edited question",
      "New answer",
    ]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
    if (originalDebug === undefined) delete process.env.OPENAI_DEBUG;
    else process.env.OPENAI_DEBUG = originalDebug;
  });

  async function start(generationId, signal) {
    const response = await app.request(`${path}/completion`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        model: "gpt-6.1-terra",
        generationId,
        messages: [{ id: "first", role: "user", content: "Hello" }],
      }),
    });
    expect(response.status).toBe(200);
    return response;
  }

  test("continues without a browser connection and saves the answer for reopening", async () => {
    const generationId = crypto.randomUUID();
    const connection = new AbortController();
    const response = await start(generationId, connection.signal);
    const reader = response.body.getReader();
    await reader.read();
    const chat = await makeRequest(app, "GET", path, { cookie });
    expect((await chat.json()).generationId).toBe(generationId);
    connection.abort();
    await reader.cancel();

    expect(providerSignal.aborted).toBe(false);
    finishResponse();
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const detail = await makeRequest(app, "GET", path, { cookie });
      if ((await detail.json()).generationId === null) break;
      await Bun.sleep(5);
    }
    const result = await makeRequest(app, "GET", `${path}/messages?latest=1`, { cookie });
    expect((await result.json()).messages).toEqual([
      expect.objectContaining({
        role: "assistant",
        content: "Saved after leaving the chat.",
        metadata: expect.objectContaining({
          stats: expect.objectContaining({ inputTokens: 5, outputTokens: 7 }),
        }),
      }),
    ]);
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: "client.detached",
        reason: "browser_disconnected",
        generationId,
      })
    );
    expect(logs).toContainEqual(expect.objectContaining({ event: "chat.saved", generationId }));
  });

  test("only the owner can stop the current generation after reopening", async () => {
    const generationId = crypto.randomUUID();
    const response = await start(generationId);
    await response.body.getReader().read();
    const forbidden = await makeRequest(app, "DELETE", `${path}/completion/${generationId}`, {
      cookie: memberCookie,
    });
    expect(forbidden.status).toBe(404);
    const stale = await makeRequest(app, "DELETE", `${path}/completion/${crypto.randomUUID()}`, {
      cookie,
    });
    expect(stale.status).toBe(200);
    expect(providerSignal.aborted).toBe(false);
    const stopped = await makeRequest(app, "DELETE", `${path}/completion/${generationId}`, {
      cookie,
    });
    expect(stopped.status).toBe(200);
    expect(providerSignal.aborted).toBe(true);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const detail = await makeRequest(app, "GET", path, { cookie });
      if ((await detail.json()).generationId === null) {
        expect(logs).toContainEqual(
          expect.objectContaining({ event: "chat.stop_requested", generationId, matched: true })
        );
        expect(logs).toContainEqual(
          expect.objectContaining({ event: "stream.aborted", reason: "user_stop", generationId })
        );
        return;
      }
      await Bun.sleep(5);
    }
    throw new Error("Stopped completion was not cleared");
  });
});

test("generated files are copied once, saved with the reply, and downloadable without OpenAI", async () => {
  resetDatabase();
  const app = createTestApp();
  const { user, cookie } = await seedAdminUser(app);
  const member = await seedMemberUser(app, cookie);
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
  dbUtils.createModel(provider, "gpt-6.1-sol", "GPT-6.1 Sol", true, "text");
  const chatId = "generated-file-chat";
  dbUtils.createChat(chatId, user.id);

  const html = "<!doctype html><p>파일 내용</p>";
  const csv = "item,quantity\nApple,2\n";
  const xlsx = await Bun.file(new URL("./fixtures/test.xlsx", import.meta.url)).arrayBuffer();
  const artifacts = [
    { ref: "cfile_html", name: "정리.html", body: html, mime: "text/html" },
    { ref: "cfile_csv", name: "stock.csv", body: csv, mime: "text/csv" },
    {
      ref: "cfile_xlsx",
      name: "stock.xlsx",
      body: xlsx,
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  ];
  const downloads = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith("/content")) {
      downloads.push(target);
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer sk-fixture");
      const file = artifacts.find(({ ref }) => target.endsWith(`/${ref}/content`));
      return file ? new Response(file.body) : new Response("Expired", { status: 404 });
    }

    expect(target).toBe("https://api.openai.com/v1/responses");
    const request = JSON.parse(init.body);
    expect(request.input[0].content).toContain(
      "Provide a clickable download link to each requested file."
    );
    const message = { type: "message", id: "msg_1" };
    const citation = (file_id, filename) => ({
      type: "response.output_text.annotation.added",
      annotation: {
        type: "container_file_citation",
        container_id: "cntr_test",
        file_id,
        filename,
        start_index: 0,
        end_index: 5,
      },
    });
    const codeInterpreterCall = {
      type: "code_interpreter_call",
      id: "ci_1",
      container_id: "cntr_test",
      code: null,
      outputs: null,
      status: "in_progress",
    };
    const events = [
      { type: "response.output_item.added", item: codeInterpreterCall, output_index: 0 },
      {
        type: "response.code_interpreter_call_code.done",
        item_id: "ci_1",
        output_index: 0,
        code: "print('generated')",
      },
      {
        type: "response.output_item.done",
        item: { ...codeInterpreterCall, code: "print('generated')", status: "completed" },
        output_index: 0,
      },
      { type: "response.output_item.added", item: message, output_index: 1 },
      { type: "response.output_text.delta", item_id: message.id, delta: "파일을 생성했습니다." },
      ...artifacts.map(({ ref, name }) => citation(ref, name)),
      citation("cfile_html", "정리.html"),
      citation("cfile_expired", "expired.csv"),
      { type: "response.output_item.done", item: message, output_index: 1 },
      { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  const reply = { role: "assistant", content: "파일을 생성했습니다." };
  try {
    const completion = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      cookie,
      body: {
        model: "gpt-6.1-sol",
        messages: [{ id: "request", role: "user", content: "Create an HTML file" }],
      },
    });
    expect(completion.status).toBe(200);
    const stream = await completion.text();
    const finish = stream.split("\n").find((line) => line.startsWith('data: {"type":"finish"'));
    const metadata = JSON.parse(finish.slice(6)).messageMetadata;
    const { fileIds } = metadata;
    reply.fileIds = fileIds;
    expect(stream).toContain('"toolName":"codeInterpreter"');
    expect(stream).not.toContain('"type":"source-document"');
    expect(stream).not.toContain('"type":"error"');
    expect(metadata.generatedFileDownloadFailed).toBe(true);
    expect(fileIds).toHaveLength(artifacts.length);
    expect(downloads).toEqual([
      ...artifacts.map(
        ({ ref }) => `https://api.openai.com/v1/containers/cntr_test/files/${ref}/content`
      ),
      "https://api.openai.com/v1/containers/cntr_test/files/cfile_expired/content",
    ]);
    globalThis.fetch = originalFetch;

    const history = await makeRequest(app, "GET", `/api/chats/${chatId}/messages`, { cookie });
    expect((await history.json()).messages).toEqual([expect.objectContaining(reply)]);

    const forbidden = await makeRequest(app, "GET", `/api/files/${fileIds[0]}/content`, {
      cookie: member.cookie,
    });
    expect(forbidden.status).toBe(403);
    for (const [index, { name, mime, body }] of artifacts.entries()) {
      const response = await makeRequest(app, "GET", `/api/files/${fileIds[index]}/content`, {
        cookie,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe(mime);
      const disposition = response.headers.get("Content-Disposition");
      expect(disposition).toStartWith("attachment;");
      expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`);
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(body));
    }
  } finally {
    globalThis.fetch = originalFetch;
    for (const file of dbUtils.getFilesByUserId(user.id)) {
      await makeRequest(app, "DELETE", `/api/files/${file.id}`, { cookie });
    }
  }
});
