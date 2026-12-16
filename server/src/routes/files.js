import { Hono } from "hono";
import { randomUUID } from "crypto";
import { rmSync } from "fs";
import { mkdir, rename, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import {
  FILE_CATEGORIES,
  FILE_CONSTANTS,
  HTML_FILENAME_STEM,
  formatFileSize,
} from "@faster-chat/shared";
import db, { dbUtils } from "../lib/db.js";
import { ensureSession } from "../middleware/auth.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { HTTP_STATUS } from "../lib/httpStatus.js";
import { ENDPOINT_RATE_LIMITS } from "../lib/constants.js";
import {
  validateFile,
  calculateFileHash,
  deleteFileFromDisk,
  ensureUploadDirectory,
  validateFileAccess,
  getAttachmentDownloadPolicy,
  FILE_CONFIG,
} from "../lib/fileUtils.js";
import { validateImageDimensions } from "../lib/imageValidation.js";
import { validatePdf } from "../lib/pdfValidation.js";
import { checkStoredHtml, isHtmlFile, scanHtml } from "../lib/siteHtml.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "../../..");

export const filesRouter = new Hono();

// Apply auth middleware to all routes
filesRouter.use("/*", ensureSession);

function contentDisposition(disposition, filename) {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

filesRouter.post("/", createRateLimiter(ENDPOINT_RATE_LIMITS.FILE_UPLOAD), async (c) => {
  const user = c.get("user");
  const formData = await c.req.formData();
  const file = formData.get("file");

  if (!file || !(file instanceof File)) {
    return c.json({ error: "No file provided" }, HTTP_STATUS.BAD_REQUEST);
  }

  const storageUpload = formData.get("source") === "file-storage";
  let filename = file.name;
  if (storageUpload) {
    const extension = filename.match(/\.html?$/i)?.[0];
    if (
      !extension ||
      filename.length === extension.length ||
      filename.length > FILE_CONSTANTS.MAX_FILENAME_LENGTH ||
      /[/\\\p{Cc}]/u.test(filename)
    ) {
      return c.json({ error: "HTML 파일(.html, .htm)을 선택해주세요." }, 400);
    }
    const stem = formData.get("stem");
    if (stem !== null) {
      if (typeof stem !== "string" || !HTML_FILENAME_STEM.test(stem)) {
        return c.json(
          { error: "파일명에는 영문, 숫자, 하이픈, 밑줄, 마침표만 사용할 수 있습니다." },
          400
        );
      }
      filename = stem + extension;
    }
    if (dbUtils.hasFilename(user.id, filename)) {
      return c.json({ error: "같은 이름의 파일이 있습니다. 다른 파일명을 입력해주세요." }, 409);
    }
  }
  const validation = validateFile({
    mimeType: file.type,
    size: file.size,
    filename,
  });
  if (!validation.valid) {
    return c.json({ error: validation.error }, HTTP_STATUS.BAD_REQUEST);
  }
  const classification = validation.classification;
  const isLongMessage =
    formData.get("source") === "long-message" &&
    classification.category === FILE_CATEGORIES.TEXT_LIKE &&
    classification.extension === "txt";

  // Generate file ID
  const fileId = randomUUID();

  // Read file contents
  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (classification?.category === FILE_CATEGORIES.PDF) {
    try {
      await validatePdf(buffer);
    } catch (error) {
      return c.json({ error: error.message }, HTTP_STATUS.BAD_REQUEST);
    }
  }

  let imageDimensions = null;
  if (classification?.category === FILE_CATEGORIES.IMAGE) {
    try {
      imageDimensions = validateImageDimensions(
        buffer,
        classification.effectiveMimeType,
        file.name
      );
    } catch (err) {
      return c.json({ error: err.message }, HTTP_STATUS.BAD_REQUEST);
    }
  }

  // Calculate file hash — it is the storage identity: identical bytes share one object on disk
  const fileHash = calculateFileHash(buffer);

  const existing = !storageUpload && dbUtils.getFileByUserIdAndHash(user.id, fileHash);
  if (existing) {
    if (isLongMessage && !existing.meta?.isLongMessage) {
      dbUtils.updateFileMetadata(existing.id, { ...existing.meta, isLongMessage: true });
    }
    return c.json({
      id: existing.id,
      filename: existing.filename,
      size: existing.size,
      sizeFormatted: formatFileSize(existing.size),
      mimeType: existing.mime_type,
      category: existing.meta?.attachmentCategory ?? null,
      hash: existing.hash,
      createdAt: existing.created_at,
    });
  }

  const siteCheck = isHtmlFile(filename, file.type)
    ? scanHtml(buffer, filename, file.type, fileHash)
    : undefined;

  // Ensure upload directory exists
  await ensureUploadDirectory();

  // Store content-addressed: uploads/<hash[0:2]>/<hash>
  const storedFilename = `${fileHash.slice(0, 2)}/${fileHash}`;
  const filePath = path.join(FILE_CONFIG.UPLOAD_DIR, storedFilename);
  const objectDir = path.dirname(filePath);
  await mkdir(objectDir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${fileId}`;
  await writeFile(tmpPath, buffer);
  await rename(tmpPath, filePath);

  // Save file metadata to database
  const relativePath = path.join("server/data/uploads", storedFilename);
  try {
    const saved = db
      .transaction(() => {
        if (storageUpload && dbUtils.hasFilename(user.id, filename)) {
          return false;
        }
        return dbUtils.createFile(
          fileId,
          user.id,
          filename,
          storedFilename,
          relativePath,
          file.type,
          file.size,
          fileHash,
          {
            originalName: filename,
            siteCheck,
            originalMimeType: classification?.originalMimeType ?? file.type,
            attachmentCategory: classification?.category ?? null,
            downloadPolicy: classification?.downloadPolicy ?? null,
            ...(isLongMessage && { isLongMessage: true }),
            ...imageDimensions,
            uploadedAt: Date.now(),
          }
        );
      })
      .immediate();
    if (!saved) {
      if (dbUtils.getFileCountByPath(relativePath) === 0) {
        await deleteFileFromDisk(filePath);
      }
      return c.json({ error: "같은 이름의 파일이 있습니다. 다른 파일명을 입력해주세요." }, 409);
    }
  } catch (err) {
    if (dbUtils.getFileCountByPath(relativePath) === 0) {
      await deleteFileFromDisk(filePath);
    }
    throw err;
  }

  return c.json({
    id: fileId,
    filename,
    siteCheck,
    size: file.size,
    sizeFormatted: formatFileSize(file.size),
    mimeType: file.type,
    category: classification?.category ?? null,
    hash: fileHash,
    createdAt: Date.now(),
  });
});

filesRouter.get("/preview/html", (c) => {
  c.set("htmlPreview", true);
  return c.html(`<!doctype html><meta charset="utf-8"><script>
    if (parent !== window) {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => {
        channel.port1.close();
        document.open();
        document.write(data);
        document.close();
      };
      parent.postMessage("html-preview-ready", location.origin, [channel.port2]);
    }
  </script>`);
});

filesRouter.get("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const file = dbUtils.getFileById(fileId);
  const access = validateFileAccess(file, user);
  if (!access.authorized) {
    const statusCode = access.reason === "File not found" ? 404 : 403;
    return c.json({ error: access.reason }, statusCode);
  }

  // Return metadata
  return c.json({
    id: file.id,
    filename: file.filename,
    size: file.size,
    sizeFormatted: formatFileSize(file.size),
    mimeType: file.mime_type,
    hash: file.hash,
    createdAt: file.created_at,
    meta: file.meta,
  });
});

filesRouter.get("/:id/content", async (c) => {
  try {
    const user = c.get("user");
    const fileId = c.req.param("id");

    const file = dbUtils.getFileById(fileId);
    const access = validateFileAccess(file, user);
    if (!access.authorized) {
      const statusCode = access.reason === "File not found" ? 404 : 403;
      return c.json({ error: access.reason }, statusCode);
    }

    const filePath = path.join(PROJECT_ROOT, file.path);
    const diskFile = Bun.file(filePath);
    if (!(await diskFile.exists())) {
      return c.json({ error: "File not found on disk" }, HTTP_STATUS.NOT_FOUND);
    }

    // Determine download policy based on file type
    const downloadPolicy = getAttachmentDownloadPolicy(file);

    // Set appropriate headers
    let disposition;
    if (downloadPolicy === "attachmentOnly" || downloadPolicy === "textAttachmentOnly") {
      disposition = "attachment";
    } else {
      disposition = "inline";
    }

    c.header("Content-Type", file.mime_type || "application/octet-stream");
    c.header("Content-Length", file.size.toString());
    c.header("Content-Disposition", contentDisposition(disposition, file.filename));

    // Add nosniff header for all file downloads to prevent MIME type sniffing
    c.header("X-Content-Type-Options", "nosniff");

    return new Response(diskFile, { headers: c.res.headers });
  } catch (error) {
    console.error("Get file content error:", error);
    if (error.code === "ENOENT") {
      return c.json({ error: "File not found on disk" }, HTTP_STATUS.NOT_FOUND);
    }
    return c.json({ error: "Failed to retrieve file" }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
  }
});

filesRouter.delete("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const file = dbUtils.getFileById(fileId);
  const access = validateFileAccess(file, user);
  if (!access.authorized) {
    const statusCode = access.reason === "File not found" ? 404 : 403;
    return c.json({ error: access.reason }, statusCode);
  }

  const deleted = db
    .transaction(() => {
      if (db.query("SELECT 1 FROM sites WHERE file_id = ?").get(fileId)) {
        return null;
      }
      // Remember the reply boundary so a deleted output never selects an older answer's file.
      if (file.meta?.type === "generated" || file.meta?.type === "generated-document") {
        db.query(
          `
        UPDATE messages SET metadata = json_set(COALESCE(metadata, '{}'), '$.generatedFileDeleted', 1)
        WHERE role = 'assistant' AND id IN (SELECT message_id FROM message_files WHERE file_id = ?)
      `
        ).run(fileId);
      }
      if (!dbUtils.deleteFile(fileId)) {
        return false;
      }
      if (dbUtils.getFileCountByPath(file.path) === 0) {
        rmSync(path.join(PROJECT_ROOT, file.path), { force: true });
      }
      return true;
    })
    .immediate();

  if (deleted === null) {
    return c.json({ error: "Delete the linked site in Sites first." }, HTTP_STATUS.CONFLICT);
  }
  if (!deleted) {
    return c.json({ error: "File not found" }, HTTP_STATUS.NOT_FOUND);
  }

  return c.json({ message: "File deleted successfully" });
});

filesRouter.get("/", async (c) => {
  const user = c.get("user");

  const files = dbUtils.getFilesByUserId(user.id);
  for (const file of files) {
    if (isHtmlFile(file.filename, file.mime_type)) {
      const { check } = await checkStoredHtml(file, { listing: true });
      file.siteCheck = { passed: check.passed, reason: check.reason };
    }
  }

  // Format response
  const formattedFiles = files.map((file) => ({
    id: file.id,
    filename: file.filename,
    size: file.size,
    sizeFormatted: formatFileSize(file.size),
    mimeType: file.mime_type,
    createdAt: file.created_at,
    isFavorite: !!file.is_favorite,
    isGenerated: file.meta?.type === "generated" || file.meta?.type === "generated-document",
    isLongMessage: !!file.meta?.isLongMessage,
    siteSlug: file.site_slug,
    siteCheck: file.siteCheck,
    chatId: file.meta?.chatId ?? null,
    prompt: file.meta?.prompt ?? null,
    model: file.meta?.model ?? null,
    modelDisplayName: file.meta?.modelDisplayName ?? null,
    aspectRatio: file.meta?.aspectRatio ?? null,
  }));

  return c.json({
    files: formattedFiles,
    total: formattedFiles.length,
  });
});
