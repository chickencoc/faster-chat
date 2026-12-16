import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { FILE_DOWNLOAD_POLICIES, getMimeFromExtension } from "@faster-chat/shared";
import { dbUtils } from "./db.js";
import { openAIErrorFields } from "./openAIDebug.js";
import {
  FILE_CONFIG,
  calculateFileHash,
  deleteFileFromDisk,
  getFileExtension,
  sanitizeFilename,
} from "./fileUtils.js";

const MAX_FILES_PER_RESPONSE = 10;
const FILE_ID_PATTERN = /^cfile_[a-z0-9_-]+$/i;
const CONTAINER_ID_PATTERN = /^cntr_[a-z0-9_-]+$/i;

const PREVIOUS_FILE =
  /(?:이전|직전|아까|방금|앞서|전에|지난번|마지막|위에)(?:에|서|에서)?\s*(?:(?:생성|작성|제작|만들|만든)[가-힣 ]{0,10})?(?:[a-z0-9]+\s*)?(?:파일|문서|이미지|그림)|(?:previous|last|earlier|previously)\s+(?:generated\s+)?(?:file|document|image)\b/i;
const FILE_NAME = /[^\s./\\]\.[a-z][a-z0-9]{0,12}(?![a-z0-9])/i;

export function resolvePreviousFile(chatId, userId, text, replacedMessageId) {
  if (!chatId || !text) {
    return null;
  }
  const prompt = text.normalize();
  const requested = PREVIOUS_FILE.test(prompt);
  const named = FILE_NAME.test(prompt);
  if (!requested && !named) {
    return null;
  }
  const files = dbUtils.getLatestGeneratedReplyFiles(chatId, userId, replacedMessageId);
  if (named) {
    const match = files.find(({ filename }) => {
      const name = RegExp.escape(filename.normalize());
      return new RegExp("(?:^|[^\\p{L}\\p{N}_-])" + name + "(?![a-z0-9_-]|\\.[a-z0-9])", "iu").test(
        prompt
      );
    });
    if (match) {
      return match;
    }
  } else if (files.length) {
    return files[0];
  }
  return requested
    ? { error: "No matching file was found in this chat's latest file response." }
    : null;
}

async function readFileBytes(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Object.assign(new Error(`OpenAI file download returned HTTP ${response.status}`), {
      status: response.status,
    });
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > FILE_CONFIG.MAX_SIZE) {
        await reader.cancel();
        throw new Error("Generated file exceeds the attachment size limit");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

async function saveFile({ userId, chatId, filename, buffer }) {
  const id = randomUUID();
  const storedFilename = path.join("artifacts", id);
  const filePath = path.join(FILE_CONFIG.UPLOAD_DIR, storedFilename);
  const mimeType = getMimeFromExtension(getFileExtension(filename)) || "application/octet-stream";
  await mkdir(path.dirname(filePath), { recursive: true });
  try {
    await writeFile(filePath, buffer);
    const saved = dbUtils.createFile(
      id,
      userId,
      filename,
      storedFilename,
      path.join("server/data/uploads", storedFilename),
      mimeType,
      buffer.length,
      calculateFileHash(buffer),
      {
        type: "generated-document",
        source: "openai",
        chatId,
        downloadPolicy: FILE_DOWNLOAD_POLICIES.ATTACHMENT_ONLY,
      }
    );
    if (!saved) throw new Error("Generated file record was not saved");
    return id;
  } catch (error) {
    await deleteFileFromDisk(filePath);
    throw error;
  }
}

export function createGeneratedFileTransform({
  userId,
  chatId,
  apiKey,
  fileIds,
  onFailure,
  debug,
}) {
  const seen = new Set();
  return () =>
    new TransformStream({
      async transform(part, controller) {
        const citation = part.providerMetadata?.openai;
        if (
          part.type !== "source" ||
          part.sourceType !== "document" ||
          citation?.type !== "container_file_citation"
        ) {
          controller.enqueue(part);
          return;
        }

        const { containerId, fileId } = citation;
        const key = `${containerId}/${fileId}`;
        if (seen.has(key)) return;
        if (seen.size >= MAX_FILES_PER_RESPONSE) {
          onFailure();
          return;
        }
        seen.add(key);
        const download = debug?.child({ operation: "container_file" });

        try {
          if (!CONTAINER_ID_PATTERN.test(containerId) || !FILE_ID_PATTERN.test(fileId)) {
            throw new Error("Invalid OpenAI container file reference");
          }
          const response = await (download?.fetch ?? fetch)(
            `https://api.openai.com/v1/containers/${containerId}/files/${fileId}/content`,
            {
              headers: { Authorization: `Bearer ${apiKey}` },
              redirect: "error",
              signal: AbortSignal.timeout(15_000),
            }
          );
          const buffer = await readFileBytes(response);
          download?.log("file.received", { bytes: buffer.byteLength });
          const filename = sanitizeFilename(
            path.posix.basename(
              part.filename.replaceAll("\\", "/").replace(/[\x00-\x1f\x7f]/g, "_")
            )
          );
          const savedFileId = await saveFile({ userId, chatId, filename, buffer });
          fileIds.push(savedFileId);
          download?.log("file.saved", { fileId: savedFileId });
        } catch (error) {
          console.warn("Could not save generated file:", openAIErrorFields(error));
          download?.log("file.failed", openAIErrorFields(error));
          onFailure();
        }
      },
    });
}
