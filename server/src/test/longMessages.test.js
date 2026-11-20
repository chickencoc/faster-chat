import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMultimodalContent } from "../lib/completion.js";
import { dbUtils } from "../lib/db.js";
import { FILE_CONFIG } from "../lib/fileUtils.js";
import { createTestApp, makeRequest, resetDatabase, seedAdminUser } from "./helpers.js";

describe("long messages", () => {
  let app, cookie, uploadDirectory;
  const originalUploadDirectory = FILE_CONFIG.UPLOAD_DIR;

  beforeAll(async () => {
    resetDatabase();
    uploadDirectory = await mkdtemp(path.join(tmpdir(), "faster-chat-long-message-"));
    FILE_CONFIG.UPLOAD_DIR = uploadDirectory;
    app = createTestApp();
    ({ cookie } = await seedAdminUser(app));
  });

  afterAll(async () => {
    FILE_CONFIG.UPLOAD_DIR = originalUploadDirectory;
    await rm(uploadDirectory, { recursive: true, force: true });
  });

  async function upload(content, source) {
    const body = new FormData();
    body.append("file", new File([content], "message.txt", { type: "text/plain" }));
    if (source) body.append("source", source);
    const response = await app.request("/api/files", {
      method: "POST",
      headers: { Cookie: cookie },
      body,
    });
    expect(response.status).toBe(200);
    return response.json();
  }

  test("passes the entire automatic TXT attachment to the model", async () => {
    const text = "가".repeat(210_000) + "\n마지막 요청을 처리해주세요.";
    const uploaded = await upload(text, "long-message");
    const file = dbUtils.getFileById(uploaded.id);
    expect(file.meta.isLongMessage).toBe(true);
    const parts = await createMultimodalContent(
      { content: "첨부 파일의 요청을 처리해주세요." },
      [file.id],
      new Map([[file.id, file]])
    );
    expect(parts[1].text).toContain(text);
    expect(parts[1].text).not.toContain("[Attachment truncated:");
  });

  test("keeps the original attachment when an edited message adds an automatic TXT", async () => {
    const original = await upload("Original attachment");
    const text = await upload("Edited input".repeat(10_000), "long-message");
    const created = await makeRequest(app, "POST", "/api/chats", {
      cookie,
      body: { message: { role: "user", content: "Original", fileIds: [original.id] } },
    }).then((response) => response.json());
    const endpoint = `/api/chats/${created.id}/messages`;
    const { messages } = await makeRequest(app, "GET", endpoint, { cookie }).then((r) => r.json());
    const message = messages[0];
    const rejected = await makeRequest(app, "PATCH", `${endpoint}/${message.id}`, {
      cookie,
      body: {
        content: "Invalid edit",
        fileIds: ["missing-file"],
        expectedLastId: message.id,
        expectedLastCreatedAt: message.createdAt,
        expectedCreatedAt: message.createdAt,
      },
    });
    expect(rejected.status).toBe(403);
    const response = await makeRequest(app, "PATCH", `${endpoint}/${message.id}`, {
      cookie,
      body: {
        content: "첨부 파일의 요청을 처리해주세요.",
        fileIds: [original.id, text.id],
        expectedLastId: message.id,
        expectedLastCreatedAt: message.createdAt,
        expectedCreatedAt: message.createdAt,
      },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).messages[0].fileIds).toEqual([original.id, text.id]);
  });

  test("automatic uploads also preserve a deduplicated TXT that was uploaded manually", async () => {
    const text = "deduplicated ".repeat(20_000) + "END";
    const manual = await upload(text);
    expect(dbUtils.getFileById(manual.id).meta.isLongMessage).toBeUndefined();
    const automatic = await upload(text, "long-message");
    expect(automatic.id).toBe(manual.id);
    const file = dbUtils.getFileById(manual.id);
    const parts = await createMultimodalContent(
      { content: "Read it" },
      [file.id],
      new Map([[file.id, file]])
    );
    expect(parts[1].text).toContain(text);
  });

  test("ordinary TXT attachments retain their existing truncation behavior", async () => {
    const text = "ordinary ".repeat(25_000) + "END";
    const uploaded = await upload(text);
    const file = dbUtils.getFileById(uploaded.id);
    const parts = await createMultimodalContent(
      { content: "Read it" },
      [file.id],
      new Map([[file.id, file]])
    );
    expect(parts[1].text).toContain("[Attachment truncated:");
    expect(parts[1].text).not.toContain("END");
  });

  test("keeps the server's 100,000-character limit for direct text requests", async () => {
    const rejected = await makeRequest(app, "POST", "/api/chats", {
      cookie,
      body: { message: { role: "user", content: "x".repeat(100_001) } },
    });
    expect(rejected.status).toBe(400);
    const accepted = await makeRequest(app, "POST", "/api/chats", {
      cookie,
      body: { message: { role: "user", content: "x".repeat(100_000) } },
    });
    expect(accepted.status).toBe(201);
  });
});
