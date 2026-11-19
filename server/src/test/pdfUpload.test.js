import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { FILE_CONFIG } from "../lib/fileUtils.js";
import { _resetRateLimits } from "../routes/auth.js";
import { createTestApp, createTestUser, getAuthCookie, resetDatabase } from "./helpers.js";

describe("PDF upload validation", () => {
  let app, cookie, uploadDirectory;
  const originalUploadDirectory = FILE_CONFIG.UPLOAD_DIR;

  beforeAll(async () => {
    resetDatabase();
    uploadDirectory = await mkdtemp(path.join(tmpdir(), "faster-chat-pdf-test-"));
    FILE_CONFIG.UPLOAD_DIR = uploadDirectory;
    app = createTestApp();
  });

  beforeEach(async () => {
    _resetRateLimits();
    const user = await createTestUser({ username: `pdf-${crypto.randomUUID()}` });
    cookie = await getAuthCookie(app, user);
  });

  afterAll(async () => {
    FILE_CONFIG.UPLOAD_DIR = originalUploadDirectory;
    await rm(uploadDirectory, { recursive: true, force: true });
  });

  async function upload(content, name = "document.pdf", type = "application/pdf") {
    const body = new FormData();
    body.append("file", new File([content], name, { type }));
    return app.request("/api/files", {
      method: "POST",
      headers: { Cookie: cookie },
      body,
    });
  }

  test("rejects the header-only PDF before creating an attachment", async () => {
    const response = await upload("%PDF-1.4\n%EOF");
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(
      "PDF 파일이 손상되었거나 올바른 형식이 아닙니다. 정상적인 PDF 파일을 다시 업로드해주세요."
    );
    const listing = await app.request("/api/files", { headers: { Cookie: cookie } });
    expect((await listing.json()).files).toEqual([]);
    expect(await readdir(uploadDirectory)).toEqual([]);
  });

  for (const useObjectStreams of [true, false]) {
    test(`accepts a valid PDF (object streams: ${useObjectStreams})`, async () => {
      const document = await PDFDocument.create();
      document.addPage().drawText("PDF upload validation");
      const bytes = await document.save({ useObjectStreams });
      const response = await upload(bytes);
      expect(response.status).toBe(200);
      const saved = await response.json();
      expect(saved.id).toBeTruthy();
      expect(saved.category).toBe("pdf");
      expect(saved.size).toBe(bytes.length);
    });
  }

  test("rejects a truncated PDF even when the page objects are intact", async () => {
    const document = await PDFDocument.create();
    document.addPage();
    const bytes = Buffer.from(await document.save({ useObjectStreams: false }));
    const response = await upload(bytes.subarray(0, bytes.lastIndexOf("startxref")));
    expect(response.status).toBe(400);
  });

  for (const [name, content, mimeType] of [
    ["non-PDF data", "not a PDF", "application/pdf"],
    ["a forged PDF trailer", "%PDF-1.4\nstartxref\n0\n%%EOF", "application/pdf"],
    ["a corrupt PDF with generic MIME", "%PDF-1.4\n%EOF", "application/octet-stream"],
    [
      "missing page objects",
      "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\nstartxref\n0\n%%EOF",
      "application/pdf",
    ],
  ]) {
    test(`rejects ${name}`, async () => {
      const response = await upload(content, "corrupt.pdf", mimeType);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain("PDF 파일이 손상되었거나");
    });
  }

  test("rejects a PDF without pages", async () => {
    const document = await PDFDocument.create();
    const response = await upload(await document.save({ addDefaultPage: false }));
    expect(response.status).toBe(400);
  });

  test("preserves valid PDF uploads with generic MIME and duplicate content", async () => {
    const document = await PDFDocument.create();
    document.addPage();
    const bytes = await document.save();
    const first = await upload(bytes, "valid.pdf", "application/octet-stream");
    const second = await upload(bytes, "valid.pdf");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await first.json()).id).toBe((await second.json()).id);
  });
});
