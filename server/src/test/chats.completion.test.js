import { describe, test, expect, beforeAll, beforeEach, afterEach, mock } from "bun:test";
import { getSystemPrompt, MESSAGE_CONSTANTS } from "@faster-chat/shared";
import { readFile, rm } from "fs/promises";
import path from "path";

// Capture streamText calls before any module that imports `ai` is loaded.
const streamTextCalls = [];
const aiActual = await import("ai");
mock.module("ai", () => ({
  ...aiActual,
  streamText: (opts) => {
    streamTextCalls.push(opts);
    return {
      text: Promise.resolve(""),
      toUIMessageStreamResponse: () =>
        new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    };
  },
}));

// Stub provider factory so getModelInstance() doesn't talk to a real LLM.
const PROVIDER_PDF_CAPABLE = new Set(["anthropic", "openai", "mistral", "google", "google-vertex"]);
const PROVIDER_IMAGE_CAPABLE = new Set([
  "anthropic",
  "openai",
  "mistral",
  "groq",
  "google",
  "google-vertex",
  "xai",
  "deepseek",
  "cerebras",
  "fireworks",
]);
mock.module("../lib/providerFactory.js", () => ({
  createProviderInstance: () => ({}),
  getModelInstance: () => ({ modelId: "stub-model" }),
  providerSupportsNativePdf: (providerName) => PROVIDER_PDF_CAPABLE.has(providerName),
  providerSupportsImages: (providerName) => PROVIDER_IMAGE_CAPABLE.has(providerName),
}));

const { createTestApp, resetDatabase, seedAdminUser, seedMemberUser, makeRequest } =
  await import("./helpers.js");
const { dbUtils } = await import("../lib/db.js");
const { encryptApiKey } = await import("../lib/encryption.js");
const { writeFile, mkdir } = await import("fs/promises");
const { FILE_CONFIG } = await import("../lib/fileUtils.js");
const { resolvePreviousFile } = await import("../lib/generatedFiles.js");

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

test("missing and unknown system prompt IDs select v2 while the original ID still selects v1", () => {
  expect(getSystemPrompt().id).toBe("default_v2");
  expect(getSystemPrompt("unknown").id).toBe("default_v2");
  expect(getSystemPrompt("default").id).toBe("default");
});

async function createFileFixture(ctx, { name, content, mimeType, userMessage }) {
  const { app, chatId, cookie, userId } = ctx;
  await mkdir(FILE_CONFIG.UPLOAD_DIR, { recursive: true });
  const fileId = `test-${crypto.randomUUID()}`;
  const extIndex = name.lastIndexOf(".");
  const ext = extIndex === -1 ? "" : name.slice(extIndex);
  const storedFilename = `${fileId}${ext}`;
  const filePath = path.join(FILE_CONFIG.UPLOAD_DIR, storedFilename);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  await writeFile(filePath, buf);
  dbUtils.createFile(
    fileId,
    userId,
    name,
    storedFilename,
    filePath,
    mimeType,
    buf.length,
    null,
    null
  );
  const msgRes = await makeRequest(app, "POST", `/api/chats/${chatId}/messages`, {
    body: { role: "user", content: userMessage, fileIds: [fileId] },
    cookie,
  });
  const msgId = (await msgRes.json()).id;
  return { fileId, msgId };
}

describe("chat completion - file history preservation", () => {
  let app, adminCookie, adminUserId, chatId, fileId, msg1Id, msg2Id;

  beforeAll(async () => {
    resetDatabase();
    app = createTestApp();
    const admin = await seedAdminUser(app);
    adminCookie = admin.cookie;
    adminUserId = admin.user.id;

    // Seed provider + enabled model so getModel(modelId) succeeds.
    const { encryptedKey, iv, authTag } = encryptApiKey("sk-test-key");
    const providerId = dbUtils.createProvider(
      "test-provider",
      "Test Provider",
      "official",
      null,
      encryptedKey,
      iv,
      authTag
    );
    const modelRowId = dbUtils.createModel(providerId, "stub-model", "Stub Model", true, "text");
    // Set model metadata with supports_vision for image tests
    dbUtils.setModelMetadata(modelRowId, { supports_vision: 1 });

    // Create a chat.
    const chatRes = await makeRequest(app, "POST", "/api/chats", {
      body: { title: "File history chat" },
      cookie: adminCookie,
    });
    chatId = (await chatRes.json()).id;

    // Materialize a tiny PNG on disk and register it as a file owned by admin.
    await mkdir(FILE_CONFIG.UPLOAD_DIR, { recursive: true });
    fileId = `test-file-${crypto.randomUUID()}`;
    const storedFilename = `${fileId}.png`;
    const filePath = path.join(FILE_CONFIG.UPLOAD_DIR, storedFilename);
    // 1x1 transparent PNG bytes
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
      "base64"
    );
    await writeFile(filePath, pngBytes);
    dbUtils.createFile(
      fileId,
      adminUserId,
      "tiny.png",
      storedFilename,
      filePath,
      "image/png",
      pngBytes.length,
      null,
      null
    );

    // Persist message 1 (with file attached) and message 2 (follow-up, no file).
    const m1Res = await makeRequest(app, "POST", `/api/chats/${chatId}/messages`, {
      body: { role: "user", content: "analyze this", fileIds: [fileId] },
      cookie: adminCookie,
    });
    msg1Id = (await m1Res.json()).id;

    const m2Res = await makeRequest(app, "POST", `/api/chats/${chatId}/messages`, {
      body: { role: "user", content: "follow up question", fileIds: [] },
      cookie: adminCookie,
    });
    msg2Id = (await m2Res.json()).id;
  });

  beforeEach(() => {
    streamTextCalls.length = 0;
  });

  test("historic user message with fileIds is sent to model as multimodal content", async () => {
    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        messages: [
          {
            id: msg1Id,
            role: "user",
            content: "analyze this",
            fileIds: [fileId],
          },
          {
            id: msg2Id,
            role: "user",
            content: "follow up question",
            fileIds: [],
          },
        ],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    expect(streamTextCalls.length).toBe(1);

    const sent = streamTextCalls[0].messages;
    expect(sent[0]).toEqual({ role: "system", content: getSystemPrompt("default_v2").content });
    // Find the historic message 1 ("analyze this") in the messages passed to streamText.
    const historicUserMsg = sent.find(
      (m) =>
        m.role === "user" &&
        Array.isArray(m.content) &&
        m.content.some((p) => p.type === "text" && p.text === "analyze this")
    );
    expect(historicUserMsg).toBeDefined();

    // It must carry a multimodal part for the file (image or file), not just text.
    const fileParts = historicUserMsg.content.filter(
      (p) => p.type === "image" || p.type === "file"
    );
    expect(fileParts.length).toBeGreaterThan(0);
  });

  test("saved replies and regeneration use the last 64 messages even when only two turns are displayed", async () => {
    const room = crypto.randomUUID();
    dbUtils.createChat(room, adminUserId);
    for (let i = 0; i < 66; i++) {
      dbUtils.createMessage(
        `${room}-${i}`,
        room,
        adminUserId,
        i % 2 ? "assistant" : "user",
        `turn ${i}`,
        null,
        i === 4 ? [fileId] : []
      );
    }
    const ask = dbUtils.createMessage(`${room}-66`, room, adminUserId, "user", "final question");
    const run = async (anchor) => {
      const res = await makeRequest(app, "POST", `/api/chats/${room}/completion`, {
        cookie: adminCookie,
        body: { model: "stub-model", ...anchor },
      });
      expect(res.status).toBe(200);
      await res.text();
      return streamTextCalls.at(-1).messages.filter((m) => m.role !== "system");
    };
    const sent = await run({ replyTo: { id: ask.id, createdAt: ask.created_at } });
    expect(sent).toHaveLength(MESSAGE_CONSTANTS.MAX_HISTORY);
    expect(sent[0]).toEqual({ role: "assistant", content: "turn 3" });
    expect(sent[1].content.some((part) => part.type === "image" || part.type === "file")).toBe(
      true
    );
    expect(JSON.stringify(sent.at(-1).content)).toContain("final question");
    const old = dbUtils.createMessage(
      crypto.randomUUID(),
      room,
      adminUserId,
      "assistant",
      "superseded answer"
    );
    expect(await run({ replaceMessageId: old.id })).toEqual(sent);
  });
});

describe("chat completion - Phase 3 text-like attachment inlining", () => {
  let app, adminCookie, adminUserId, chatId;

  beforeAll(async () => {
    resetDatabase();
    app = createTestApp();
    const admin = await seedAdminUser(app);
    adminCookie = admin.cookie;
    adminUserId = admin.user.id;

    // Seed provider + enabled model.
    const { encryptedKey, iv, authTag } = encryptApiKey("sk-test-key");
    const providerId = dbUtils.createProvider(
      "test-provider",
      "Test Provider",
      "official",
      null,
      encryptedKey,
      iv,
      authTag
    );
    const modelRowId = dbUtils.createModel(providerId, "stub-model", "Stub Model", true, "text");
    // Set model metadata with supports_vision for image tests
    dbUtils.setModelMetadata(modelRowId, { supports_vision: 1 });

    // Seed an anthropic provider so the PDF test passes preflight.
    const anthropicProvider = dbUtils.createProvider(
      "anthropic",
      "Anthropic",
      "official",
      null,
      encryptedKey,
      iv,
      authTag
    );
    dbUtils.createModel(anthropicProvider, "anthropic-stub", "Anthropic Stub", true, "text");

    // Create a chat.
    const chatRes = await makeRequest(app, "POST", "/api/chats", {
      body: { title: "Text attachment test chat" },
      cookie: adminCookie,
    });
    chatId = (await chatRes.json()).id;
  });

  beforeEach(() => {
    streamTextCalls.length = 0;
  });

  test("Markdown attachment creates a text part, not a file part", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "test.md",
      content: "# Test\n\nThis is a **markdown** file.",
      mimeType: "text/markdown",
      userMessage: "analyze markdown",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "analyze markdown", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    expect(userMsg.content.filter((p) => p.type === "file")).toHaveLength(0);
    const attachmentText = userMsg.content.find((p) => p.text?.includes("test.md"));
    expect(attachmentText.text).toContain("Attached file:");
    expect(attachmentText.text).toContain("Content-Type:");
    expect(attachmentText.text).toContain("```markdown");
  });

  test("JSON attachment creates a text part with proper framing", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "data.json",
      content: JSON.stringify({ key: "value", number: 42 }),
      mimeType: "application/json",
      userMessage: "parse json",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "parse json", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const attachmentText = userMsg.content.find((p) => p.text?.includes("data.json"));
    expect(attachmentText.text).toContain("application/json");
    expect(attachmentText.text).toContain("```json");
  });

  test("CSV attachment creates a text part with CSV fence", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "data.csv",
      content: "name,age\nAlice,30\nBob,25",
      mimeType: "text/csv",
      userMessage: "analyze csv",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "analyze csv", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const attachmentText = userMsg.content.find((p) => p.text?.includes("data.csv"));
    expect(attachmentText.text).toContain("text/csv");
    expect(attachmentText.text).toContain("```csv");
    expect(attachmentText.text).toContain("name,age");
  });

  test("HTML attachment creates a text part after MIME normalization", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "page.html",
      content: "<html><body>Hello</body></html>",
      mimeType: "text/html;charset=utf-8",
      userMessage: "parse html",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "parse html", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const attachmentText = userMsg.content.find((p) => p.text?.includes("page.html"));
    expect(attachmentText.text).toContain("text/html");
    expect(attachmentText.text).toContain("```html");
  });

  test("Image attachment still creates native image part (not text)", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "image.png",
      content: PNG_BYTES,
      mimeType: "image/png",
      userMessage: "describe image",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "describe image", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const imageParts = userMsg.content.filter((p) => p.type === "image");
    expect(imageParts).toHaveLength(1);
    expect(imageParts[0].image).toContain("data:image/png;base64,");
  });

  test("PNG uploaded as application/octet-stream completes as native image", async () => {
    const fd = new FormData();
    fd.append("file", new File([PNG_BYTES], "octet.png", { type: "application/octet-stream" }));

    const uploadRes = await app.request("/api/files", {
      method: "POST",
      headers: { Cookie: adminCookie },
      body: fd,
    });
    expect(uploadRes.status).toBe(200);
    const uploadBody = await uploadRes.json();
    expect(uploadBody.category).toBe("image");

    const metaRes = await makeRequest(app, "GET", `/api/files/${uploadBody.id}`, {
      cookie: adminCookie,
    });
    const metadata = await metaRes.json();
    expect(metadata.meta.attachmentCategory).toBe("image");
    expect(metadata.meta.width).toBe(1);
    expect(metadata.meta.height).toBe(1);

    const msgRes = await makeRequest(app, "POST", `/api/chats/${chatId}/messages`, {
      body: { role: "user", content: "describe octet image", fileIds: [uploadBody.id] },
      cookie: adminCookie,
    });
    const msgId = (await msgRes.json()).id;

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [
          {
            id: msgId,
            role: "user",
            content: "describe octet image",
            fileIds: [uploadBody.id],
          },
        ],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const imageParts = userMsg.content.filter((p) => p.type === "image");
    expect(imageParts).toHaveLength(1);
    expect(imageParts[0].image).toContain("data:image/png;base64,");
  });

  test("PDF attachment still creates native file part (not text)", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "doc.pdf",
      content: Buffer.from("%PDF-1.4\n%EOF"),
      mimeType: "application/pdf",
      userMessage: "read pdf",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "anthropic-stub",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "read pdf", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const fileParts = userMsg.content.filter((p) => p.type === "file");
    expect(fileParts).toHaveLength(1);
    expect(fileParts[0].mediaType).toBe("application/pdf");
  });

  test("Large text attachment is truncated with notice", async () => {
    const { MAX_INLINE_TEXT_ATTACHMENT_CHARS } = await import("../lib/fileUtils.js");
    const largeContent = "x".repeat(MAX_INLINE_TEXT_ATTACHMENT_CHARS + 1000);
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "large.txt",
      content: largeContent,
      mimeType: "text/plain",
      userMessage: "read large",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "read large", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const attachmentText = userMsg.content.find((p) => p.text?.includes("large.txt"));
    expect(attachmentText.text).toContain("[Attachment truncated:");
    expect(attachmentText.text).toContain(`showing first ${MAX_INLINE_TEXT_ATTACHMENT_CHARS}`);
  });
});

describe("chat completion - Phase 4 PDF preflight", () => {
  let app, adminCookie, adminUserId, chatId;

  beforeAll(async () => {
    resetDatabase();
    app = createTestApp();
    const admin = await seedAdminUser(app);
    adminCookie = admin.cookie;
    adminUserId = admin.user.id;

    const { encryptedKey, iv, authTag } = encryptApiKey("sk-test-key");
    const seed = (name, label) => {
      const id = dbUtils.createProvider(name, label, "official", null, encryptedKey, iv, authTag);
      dbUtils.createModel(id, `${name}-model`, label, true, "text");
    };
    seed("test-provider", "Test Provider");
    dbUtils.createModel(
      dbUtils.createProvider("stub-only", "Stub", "official", null, encryptedKey, iv, authTag),
      "stub-model",
      "Stub Model",
      true,
      "text"
    );
    seed("anthropic", "Anthropic");
    seed("openai", "OpenAI");
    seed("groq", "Groq");

    const chatRes = await makeRequest(app, "POST", "/api/chats", {
      body: { title: "PDF preflight test chat" },
      cookie: adminCookie,
    });
    chatId = (await chatRes.json()).id;
  });

  beforeEach(() => {
    streamTextCalls.length = 0;
  });

  test("Anthropic + PDF passes preflight and produces native PDF file part", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "doc.pdf",
      content: Buffer.from("%PDF-1.4\n%EOF"),
      mimeType: "application/pdf",
      userMessage: "read pdf",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "anthropic-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "read pdf", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const fileParts = userMsg.content.filter((p) => p.type === "file");
    expect(fileParts).toHaveLength(1);
    expect(fileParts[0].mediaType).toBe("application/pdf");
  });

  test("Groq + PDF returns 400 with clear error", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "report.pdf",
      content: Buffer.from("%PDF-1.4\n%EOF"),
      mimeType: "application/pdf",
      userMessage: "read pdf",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "groq-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "read pdf", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    // Client parser (extractErrorMessage) depends on this {code, error, details} shape.
    expect(typeof body.code).toBe("string");
    expect(typeof body.error).toBe("string");
    expect(Array.isArray(body.details)).toBe(true);
    expect(body.code).toBe("ATTACHMENT_PROVIDER_UNSUPPORTED");
    expect(body.error).toBe("One or more attachments are not supported by the selected model.");
    expect(body.details).toHaveLength(1);
    expect(body.details[0].filename).toBe("report.pdf");
    expect(body.details[0].reason).toContain("does not support PDFs");
    expect(streamTextCalls).toHaveLength(0);
  });

  test("OpenAI + PDF passes preflight", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "doc.pdf",
      content: Buffer.from("%PDF-1.4\n%EOF"),
      mimeType: "application/pdf",
      userMessage: "read pdf",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "openai-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "read pdf", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    const userMsg = streamTextCalls[0].messages.find(
      (m) => m.role === "user" && Array.isArray(m.content)
    );
    const fileParts = userMsg.content.filter((p) => p.type === "file");
    expect(fileParts).toHaveLength(1);
    expect(fileParts[0].mediaType).toBe("application/pdf");
  });

  test("OpenAI usage includes every finished step independently of saved messages", async () => {
    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "openai-model",
        messages: [{ id: crypto.randomUUID(), role: "user", content: "Use two steps" }],
      },
      cookie: adminCookie,
    });
    expect(res.status).toBe(200);
    const onStepFinish = streamTextCalls[0].onStepFinish;
    onStepFinish({ usage: { inputTokens: 35, outputTokens: 15 } });
    onStepFinish({ usage: { inputTokens: 45, outputTokens: 5 } });

    const usage = await makeRequest(app, "GET", "/api/admin/usage", { cookie: adminCookie });
    const { users } = await usage.json();
    expect(users[0].lastChatAt).toBeGreaterThan(0);
    expect(users[0].models[0]).toMatchObject({
      model: "openai-model",
      inputTokens: 80,
      outputTokens: 20,
      totalTokens: 100,
    });
  });

  test("Text-like attachments pass for all providers", async () => {
    const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
    const { fileId, msgId } = await createFileFixture(ctx, {
      name: "doc.md",
      content: "# Test Markdown",
      mimeType: "text/markdown",
      userMessage: "read markdown",
    });

    const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      body: {
        model: "stub-model",
        systemPromptId: "default",
        messages: [{ id: msgId, role: "user", content: "read markdown", fileIds: [fileId] }],
      },
      cookie: adminCookie,
    });

    expect(res.status).toBe(200);
    expect(streamTextCalls).toHaveLength(1);
  });

  describe("Phase 5 - Office document extraction", () => {
    test("docx attachment creates a text part with extracted content", async () => {
      const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
      const { fileId, msgId } = await createFileFixture(ctx, {
        name: "test.docx",
        content: await readFile(path.join(__dirname, "fixtures", "test.docx")),
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        userMessage: "analyze docx",
      });

      const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
        body: {
          model: "stub-model",
          systemPromptId: "default",
          messages: [{ id: msgId, role: "user", content: "analyze docx", fileIds: [fileId] }],
        },
        cookie: adminCookie,
      });

      expect(res.status).toBe(200);
      const userMsg = streamTextCalls[0].messages.find(
        (m) => m.role === "user" && Array.isArray(m.content)
      );
      expect(userMsg.content.filter((p) => p.type === "file")).toHaveLength(0);
      const attachmentText = userMsg.content.find((p) => p.text?.includes("test.docx"));
      expect(attachmentText.text).toContain("Attached file:");
      expect(attachmentText.text).toContain("First paragraph text");
      expect(attachmentText.text).toContain("Second paragraph with some content");
    });

    test("docx attachment without an extension extracts from its Office MIME type", async () => {
      const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
      const { fileId, msgId } = await createFileFixture(ctx, {
        name: "report",
        content: await readFile(path.join(__dirname, "fixtures", "test.docx")),
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        userMessage: "analyze extensionless docx",
      });

      const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
        body: {
          model: "stub-model",
          systemPromptId: "default",
          messages: [
            {
              id: msgId,
              role: "user",
              content: "analyze extensionless docx",
              fileIds: [fileId],
            },
          ],
        },
        cookie: adminCookie,
      });

      expect(res.status).toBe(200);
      const userMsg = streamTextCalls[0].messages.find(
        (m) => m.role === "user" && Array.isArray(m.content)
      );
      expect(userMsg.content.filter((p) => p.type === "file")).toHaveLength(0);
      const attachmentText = userMsg.content.find((p) => p.text?.includes("report"));
      expect(attachmentText.text).toContain("Attached file:");
      expect(attachmentText.text).toContain("First paragraph text");
      expect(attachmentText.text).toContain("Second paragraph with some content");
    });

    test("xlsx attachment creates a text part with extracted content", async () => {
      const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
      const { fileId, msgId } = await createFileFixture(ctx, {
        name: "test.xlsx",
        content: await readFile(path.join(__dirname, "fixtures", "test.xlsx")),
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        userMessage: "analyze xlsx",
      });

      const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
        body: {
          model: "stub-model",
          systemPromptId: "default",
          messages: [{ id: msgId, role: "user", content: "analyze xlsx", fileIds: [fileId] }],
        },
        cookie: adminCookie,
      });

      expect(res.status).toBe(200);
      const userMsg = streamTextCalls[0].messages.find(
        (m) => m.role === "user" && Array.isArray(m.content)
      );
      expect(userMsg.content.filter((p) => p.type === "file")).toHaveLength(0);
      const attachmentText = userMsg.content.find((p) => p.text?.includes("test.xlsx"));
      expect(attachmentText.text).toContain("Attached file:");
      expect(attachmentText.text).toContain("Header A");
      expect(attachmentText.text).toContain("Header B");
    });

    test("pptx attachment creates a text part with extracted content", async () => {
      const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
      const { fileId, msgId } = await createFileFixture(ctx, {
        name: "test.pptx",
        content: await readFile(path.join(__dirname, "fixtures", "test.pptx")),
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        userMessage: "analyze pptx",
      });

      const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
        body: {
          model: "stub-model",
          systemPromptId: "default",
          messages: [{ id: msgId, role: "user", content: "analyze pptx", fileIds: [fileId] }],
        },
        cookie: adminCookie,
      });

      expect(res.status).toBe(200);
      const userMsg = streamTextCalls[0].messages.find(
        (m) => m.role === "user" && Array.isArray(m.content)
      );
      expect(userMsg.content.filter((p) => p.type === "file")).toHaveLength(0);
      const attachmentText = userMsg.content.find((p) => p.text?.includes("test.pptx"));
      expect(attachmentText.text).toContain("Attached file:");
      expect(attachmentText.text).toContain("Slide 1 Title");
      expect(attachmentText.text).toContain("Slide 1 content text");
    });

    test("legacy .doc file returns clear error in preflight", async () => {
      const ctx = { app, chatId, cookie: adminCookie, userId: adminUserId };
      const { fileId, msgId } = await createFileFixture(ctx, {
        name: "legacy.doc",
        content: Buffer.from("fake legacy doc content"),
        mimeType: "application/msword",
        userMessage: "analyze doc",
      });

      const res = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
        body: {
          model: "stub-model",
          systemPromptId: "default",
          messages: [{ id: msgId, role: "user", content: "analyze doc", fileIds: [fileId] }],
        },
        cookie: adminCookie,
      });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("One or more attachments are not supported by the selected model.");
      expect(body.details).toHaveLength(1);
      expect(body.details[0].filename).toBe("legacy.doc");
      expect(body.details[0].reason).toContain("not supported");
    });
  });
});

describe("chat completion - referencing a previous output", () => {
  let app, user, cookie;
  const chatId = "ref-chat";
  const files = [];

  async function createFile(filename, contents, source = chatId, type = "generated-document") {
    const id = crypto.randomUUID();
    const diskPath = path.join(FILE_CONFIG.UPLOAD_DIR, id);
    await writeFile(diskPath, contents);
    files.push(diskPath);
    dbUtils.createFile(
      id,
      user.id,
      filename,
      id,
      "server/data/uploads/" + id,
      "text/plain",
      contents.length,
      null,
      { type, chatId: source }
    );
    return id;
  }

  beforeEach(async () => {
    resetDatabase();
    app = createTestApp();
    ({ user, cookie } = await seedAdminUser(app));
    await mkdir(FILE_CONFIG.UPLOAD_DIR, { recursive: true });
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
    dbUtils.createModel(provider, "stub-model", "Model without Code Interpreter", true, "text");
    dbUtils.createChat(chatId, user.id);
    dbUtils.createChat("other", user.id);
    const old = await createFile("old.md", "Earlier reply data");
    const first = await createFile("정리 (1).html", "<h1>First attachment</h1>");
    const latest = await createFile("stock.csv", "New data,12");
    const upload = await createFile("mine.txt", "Regular upload", chatId, "upload");
    const unrelated = await createFile("other.csv", "Other room data", "other");
    const reply = (id, room, ids) =>
      dbUtils.createMessage(id, room, user.id, "assistant", "Done", null, ids);
    reply("older", chatId, [old]);
    reply("generated", chatId, [latest, first]);
    reply("manual", chatId, [upload]);
    reply("unrelated", "other", [unrelated]);
    for (let i = 0; i < 66; i++) {
      reply("plain-" + i, chatId, []);
    }
    streamTextCalls.length = 0;
  });

  afterEach(async () => {
    for (const file of files.splice(0)) {
      await rm(file, { force: true });
    }
  });

  async function ask(content) {
    const saved = dbUtils.createMessage(crypto.randomUUID(), chatId, user.id, "user", content);
    const response = await makeRequest(app, "POST", `/api/chats/${chatId}/completion`, {
      cookie,
      body: {
        model: "stub-model",
        memoryEnabled: false,
        replyTo: { id: saved.id, createdAt: saved.created_at },
      },
    });
    await response.text();
    expect(response.status).toBe(200);
    return JSON.stringify(streamTextCalls.at(-1).messages);
  }

  test("sends only the newest file from the most recent output, even beyond model history", async () => {
    const input = await ask("이전에 생성했던 파일을 확인해줘.");
    expect(input).toContain("New data,12");
    expect(input).not.toMatch(/Earlier reply data|First attachment|Regular upload|Other room data/);
    expect(dbUtils.getFilesByUserId(user.id)).toHaveLength(5);
    const ordinary = await ask("이번에는 다른 질문이야.");
    expect(ordinary).not.toContain("New data,12");
  });

  test("a normalized filename selects exactly one attachment from that answer", async () => {
    const input = await ask("이전에 생성했던 파일 중 `정리 (1).HTML`을 검토해줘.".normalize("NFD"));
    expect(input).toContain("<h1>First attachment</h1>");
    expect(input).not.toContain("New data,12");
    expect(resolvePreviousFile(chatId, user.id, "stock.csv를 열어줘").filename).toBe("stock.csv");
    expect(resolvePreviousFile(chatId, user.id, "otherstock.csv를 생성해줘")).toBeNull();
  });

  test("recognizes follow-up edits without a literal 'previous file' or filename", async () => {
    const html = await createFile("simple_invitation.html", "<h1>Invite</h1>");
    dbUtils.createMessage("invite", chatId, user.id, "assistant", "다운로드", null, [html]);
    const select = (text) => resolvePreviousFile(chatId, user.id, text);
    for (const prompt of [
      "방금 만들어준 html에서 폰트를 noto sans kr로 변경해줘. google web font 사용해서",
      "파일의 개략도가 너무 한국 지형하고 차이가 커 좀 더 구체적으로 지리를 표현해줘.",
      "이전 파일에서 지도만 무료 일반 지도를 사용해줘",
      "방금 만든 HTML에서 제목만 바꿔줘",
      "이 파일에서 제목만 수정해 줘.",
    ]) {
      expect(select(prompt)?.id).toBe(html);
    }
    for (const prompt of [
      "간단한 초대장 페이지 만들어줘.",
      "새로운 HTML 파일을 만들어줘",
      "HTML에서 폰트 바꾸는 방법은?",
      "프로필 파일의 확장자가 뭐야?",
    ]) {
      expect(select(prompt)).toBeNull();
    }
    const previousReply = { role: "assistant", fileIds: [html] };
    const afterFile = (text, hasAttachments = false) =>
      resolvePreviousFile(chatId, user.id, text, undefined, { previousReply, hasAttachments });
    expect(afterFile("추가로 오늘 뉴스 알려줘")).toBeNull();
    expect(afterFile("HTML에서 글씨를 변경하는 방법은?")).toBeNull();
    expect(afterFile("제목만 수정해줘", true)).toBeNull();
    expect(afterFile("이 파일의 폰트만 바꿔줘", true)).toBeNull();
    expect(afterFile("이전 파일의 사진을 첨부 이미지로 바꿔줘", true)?.id).toBe(html);
    expect(afterFile("수정할 수 있는 새 HTML 파일을 만들어줘")).toBeNull();
    expect(afterFile("이전 파일에 https://example.com 링크를 추가해줘")?.id).toBe(html);
    expect(afterFile("이전 파일의 제목만 수정해서 invitation-v2.html로 저장해줘")?.id).toBe(html);
    expect(afterFile("없는.html을 수정해줘")).toHaveProperty("error");
    expect(afterFile("초대장과 별개로 새 HTML 파일을 만들고 버튼을 추가해줘")).toBeNull();
  });

  test("does not substitute older, uploaded, deleted or cross-user outputs", async () => {
    const other = await seedMemberUser(app, cookie);
    const select = (text) => resolvePreviousFile(chatId, user.id, text);
    for (const name of ["old.md", "other.csv", "mine.txt"]) {
      expect(select("이전에 생성했던 파일 " + name + "을 열어줘")).toHaveProperty("error");
    }
    expect(resolvePreviousFile(chatId, other.user.id, "이전에 생성했던 파일")).toHaveProperty(
      "error"
    );
    expect(resolvePreviousFile(chatId, user.id, "이전에 생성했던 파일", "generated").filename).toBe(
      "old.md"
    );
    for (const file of dbUtils.getLatestGeneratedReplyFiles(chatId, user.id)) {
      const del = await makeRequest(app, "DELETE", "/api/files/" + file.id, { cookie });
      expect(del.status).toBe(200);
    }
    expect(select("이전에 생성했던 파일")).toHaveProperty("error");
    expect(select("stock.csv를 확인해줘")).toBeNull();
  });

  test("a failed file save cannot silently switch an edit to an older version", () => {
    dbUtils.createMessage("failed", chatId, user.id, "assistant", "다운로드", null, null, {
      generatedFileDownloadFailed: true,
    });
    expect(resolvePreviousFile(chatId, user.id, "이전 파일을 수정해줘")).toHaveProperty("error");
    const previousReply = { role: "assistant", metadata: { generatedFileDownloadFailed: true } };
    expect(
      resolvePreviousFile(chatId, user.id, "제목만 바꿔줘", undefined, { previousReply })
    ).toHaveProperty("error");
  });

  test("ordinary creation requests without a prior file are not treated as edits", () => {
    expect(resolvePreviousFile("empty-chat", user.id, "이미지를 추가해줘")).toBeNull();
  });
});
