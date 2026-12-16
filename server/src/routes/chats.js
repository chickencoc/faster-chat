import { Hono } from "hono";
import { z } from "zod";
import { createUIMessageStreamResponse, streamText } from "ai";
import { openai } from "@ai-sdk/openai";
import db, { dbUtils } from "../lib/db.js";
import { ensureSession } from "../middleware/auth.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { HTTP_STATUS } from "../lib/httpStatus.js";
import {
  UI_CONSTANTS,
  MESSAGE_CONSTANTS,
  DEFAULT_SYSTEM_PROMPT_ID,
  FILE_GENERATION_INSTRUCTION_V2,
  FILE_CATEGORIES,
  getSystemPrompt,
  COMPLETION_CONSTANTS,
  WEB_SEARCH_CONSTANTS,
  OPENAI_REASONING_EFFORTS,
  OPENAI_IMAGE_MODELS,
  supportsOpenAIReasoning,
  supportsOpenAIImageComplexity,
} from "@faster-chat/shared";
import { createWebSearchTool } from "../lib/tools/webSearch.js";
import { createFetchUrlTool } from "../lib/tools/fetchUrl.js";
import { decryptApiKey } from "../lib/encryption.js";
import { getModelInstance } from "../lib/providerFactory.js";
import { getIssueSuggestions, timeUntilIssueRefresh } from "../lib/chatSuggestions.js";
import { createOpenAIToolUsageTracker } from "../lib/openAIToolUsage.js";
import {
  createOpenAIDebug,
  openAIErrorFields,
  openAIUsageFields,
  traceOpenAIStream,
} from "../lib/openAIDebug.js";
import {
  createGeneratedFileTransform,
  prepareDocumentContainer,
  PREVIOUS_DOCUMENT_INSTRUCTION,
  resolvePreviousFile,
} from "../lib/generatedFiles.js";
import { createGeneratedImageTransform } from "../lib/generatedImages.js";
import {
  createAnswerTextDetector,
  getCompletedMessage,
  getCompletionStats,
  keepGenerationRunning,
} from "../lib/chatGeneration.js";
import { humanizeProviderError } from "../lib/providerErrors.js";
import { getAttachmentCategory, preflightAttachments } from "../lib/fileUtils.js";
import { ENDPOINT_RATE_LIMITS } from "../lib/constants.js";
import {
  wrapModelWithMemory,
  extractMemories,
  getExtractionModel,
  isMemoryEnabledForRequest,
} from "../lib/memory.js";
import {
  applyCacheControl,
  AttachmentDenialError,
  convertToModelMessages,
  mapAttachmentError,
} from "../lib/completion.js";

export const chatsRouter = new Hono();
const activeGenerations = new Map();
const MAX_GENERATION_DURATION_MS = 10 * 60 * 1000;

chatsRouter.use("/*", ensureSession);

// Validation schemas
const ReplyToSchema = z.object({ id: z.string(), createdAt: z.number().int() });

function isCurrentUserTurn(chatId, userId, replyTo) {
  const latest = dbUtils.getLatestMessage(chatId, userId);
  return (
    latest?.role === "user" && latest.id === replyTo.id && latest.created_at === replyTo.createdAt
  );
}

const MessageSchema = z.object({
  id: z.string().optional(),
  role: z.enum(["user", "assistant", "system"]),
  content: z.string().max(MESSAGE_CONSTANTS.MAX_CONTENT_LENGTH),
  model: z.string().optional(),
  fileIds: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  replyTo: ReplyToSchema.optional(),
});

const PatchChatSchema = z.object({
  title: z.string().max(200).optional(),
});

function truncateToTitle(text) {
  if (text.length <= UI_CONSTANTS.CHAT_TITLE_MAX_LENGTH) {
    return text;
  }
  return text.slice(0, UI_CONSTANTS.CHAT_TITLE_MAX_LENGTH) + UI_CONSTANTS.CHAT_TITLE_ELLIPSIS;
}

async function updateChatAfterMessage(chatId, validated) {
  if (validated.role === "user") {
    const isFirstMessage = dbUtils.getMessageCountByChat(chatId) === 1;
    if (isFirstMessage) {
      let title = truncateToTitle(validated.content); // always computed
      const titleModel =
        dbUtils.getDefaultTextModelWithProvider() ||
        (validated.model && dbUtils.getEnabledModelWithProvider(validated.model));
      if (titleModel && validated.content.trim()) {
        try {
          const aiTitle = await generateChatTitle(validated.content, titleModel, chatId);
          if (aiTitle && aiTitle.trim()) {
            title = aiTitle;
          }
        } catch (err) {
          console.warn("AI title upgrade failed, keeping fallback:", err.message);
        }
      }
      dbUtils.setChatTitleIfEmpty(chatId, title);
    } else {
      dbUtils.updateChatTimestamp(chatId);
    }
  }
}

function chatStateHandler(action, message) {
  return async (c) => {
    const user = c.get("user");
    const chatId = c.req.param("chatId");

    const updated = action(chatId, user.id);
    if (!updated) {
      return c.json({ error: "Chat not found" }, HTTP_STATUS.NOT_FOUND);
    }

    return c.json({ message });
  };
}

function chatDetails(chat) {
  const generation = activeGenerations.get(chat.id);
  return {
    id: chat.id,
    title: chat.title,
    folderId: chat.folder_id,
    memoryDisabled: !!chat.memory_disabled,
    lastModel: chat.last_model,
    reasoningEffort: chat.reasoning_effort,
    lastImageModel: chat.last_image_model,
    imageComplexity: chat.image_complexity,
    generationId: generation?.id ?? null,
    ...(generation && {
      generationModel: generation.model,
      generationReplacesMessageId: generation.replacesMessageId,
    }),
    createdAt: chat.created_at,
    updatedAt: chat.updated_at,
  };
}

chatsRouter.get("/", async (c) => {
  const user = c.get("user");
  const limit = Math.min(parseInt(c.req.query("limit") || "50", 10), 100);
  const offset = parseInt(c.req.query("offset") || "0", 10);
  const chats = dbUtils.getChatsByUserIdPaginated(user.id, limit, offset);

  return c.json({
    chats: chats.map((chat) => ({
      id: chat.id,
      title: chat.title,
      folderId: chat.folder_id,
      pinnedAt: chat.pinned_at,
      archivedAt: chat.archived_at,
      createdAt: chat.created_at,
      updatedAt: chat.updated_at,
    })),
    limit,
    offset,
  });
});

chatsRouter.post("/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const title = body.title || null;
  const chatId = body.id || crypto.randomUUID();
  const folderId = body.folder_id || null;
  const initialMessage = body.message === undefined ? null : MessageSchema.parse(body.message);
  const memoryDisabled = z.boolean().default(false).parse(body.memoryDisabled);
  if (initialMessage) {
    if (
      initialMessage.role !== "user" ||
      (!initialMessage.content.trim() && !initialMessage.fileIds?.length)
    ) {
      return c.json({ error: "A first user message is required" }, HTTP_STATUS.BAD_REQUEST);
    }
    if (
      initialMessage.fileIds?.length &&
      dbUtils.getFilesByIdsForUser(initialMessage.fileIds, user.id).length !==
        initialMessage.fileIds.length
    ) {
      return c.json({ error: "Invalid attachments" }, HTTP_STATUS.FORBIDDEN);
    }
  }

  // Validate folder belongs to user if provided
  if (folderId) {
    const folder = dbUtils.getFolderByIdAndUser(folderId, user.id);
    if (!folder) {
      return c.json({ error: "Folder not found" }, HTTP_STATUS.NOT_FOUND);
    }
  }

  const firstMessage = db.transaction(() => {
    dbUtils.createChat(chatId, user.id, title, folderId);
    if (memoryDisabled) {
      dbUtils.setChatMemoryDisabled(chatId, true);
    }
    return initialMessage
      ? dbUtils.createMessage(
          initialMessage.id || crypto.randomUUID(),
          chatId,
          user.id,
          initialMessage.role,
          initialMessage.content,
          initialMessage.model || null,
          initialMessage.fileIds?.length ? initialMessage.fileIds : null,
          initialMessage.metadata || null
        )
      : null;
  })();
  if (initialMessage) {
    await updateChatAfterMessage(chatId, initialMessage);
  }
  const chat = dbUtils.getChatByIdAndUser(chatId, user.id);

  return c.json(
    {
      ...chatDetails(chat),
      ...(firstMessage ? { firstMessage } : {}),
    },
    HTTP_STATUS.CREATED
  );
});

async function loadChat(c, next) {
  if (c.get("chat")) {
    await next();
    return;
  }
  const user = c.get("user");
  const chatId = c.req.param("chatId");
  const chat = dbUtils.getChatByIdAndUser(chatId, user.id);
  if (!chat) {
    return c.json({ error: "Chat not found" }, HTTP_STATUS.NOT_FOUND);
  }
  c.set("chat", chat);
  await next();
}

chatsRouter.get("/suggestions/issues", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ topics: await getIssueSuggestions(), refreshInMs: timeUntilIssueRefresh() });
});

chatsRouter.use("/:chatId", loadChat);
chatsRouter.use("/:chatId/*", loadChat);

chatsRouter.get("/:chatId", async (c) => {
  const chat = c.get("chat");
  const generation = activeGenerations.get(chat.id);
  if (generation?.debug && !generation.statusLogged) {
    generation.statusLogged = true;
    generation.debug.log("chat.status_read", { active: true });
  }
  return c.json(chatDetails(chat));
});

chatsRouter.patch("/:chatId", async (c) => {
  const chatId = c.req.param("chatId");
  const body = await c.req.json();
  const validated = PatchChatSchema.parse(body);

  if (validated.title !== undefined) {
    dbUtils.updateChatTitle(chatId, validated.title);
  }

  return c.json(chatDetails(dbUtils.getChatById(chatId)));
});

chatsRouter.delete("/:chatId", async (c) => {
  const user = c.get("user");
  const chatId = c.req.param("chatId");

  const deleted = dbUtils.softDeleteChatByUser(chatId, user.id);
  if (!deleted) {
    return c.json({ error: "Chat not found" }, HTTP_STATUS.NOT_FOUND);
  }

  return c.json({ message: "Chat deleted successfully" });
});

chatsRouter.post("/:chatId/pin", chatStateHandler(dbUtils.pinChat, "Chat pinned successfully"));
chatsRouter.delete(
  "/:chatId/pin",
  chatStateHandler(dbUtils.unpinChat, "Chat unpinned successfully")
);
chatsRouter.post(
  "/:chatId/archive",
  chatStateHandler(dbUtils.archiveChat, "Chat archived successfully")
);
chatsRouter.delete(
  "/:chatId/archive",
  chatStateHandler(dbUtils.unarchiveChat, "Chat unarchived successfully")
);

function messageDetails(msg) {
  return {
    id: msg.id,
    role: msg.role,
    content: msg.content,
    model: msg.model,
    fileIds: msg.file_ids,
    metadata: msg.metadata || null,
    createdAt: msg.created_at,
  };
}

function messageTurnPage(chatId, userId, before) {
  const { messages, nextCursor } = dbUtils.getMessageTurnPage(chatId, userId, before);
  return { messages: messages.map(messageDetails), nextCursor };
}

chatsRouter.get("/:chatId/messages", async (c) => {
  const user = c.get("user");
  const chatId = c.req.param("chatId");

  if (c.req.query("view") === "turns") {
    return c.json(messageTurnPage(chatId, user.id, c.req.query("before")));
  }
  const limit = Math.min(parseInt(c.req.query("limit") || "200", 10), 500);
  const offset = parseInt(c.req.query("offset") || "0", 10);
  const latest = c.req.query("latest") === "1";
  const messages = dbUtils.getMessagesByChatAndUserPaginated(
    chatId,
    user.id,
    limit,
    offset,
    latest
  );

  return c.json({
    messages: messages.map(messageDetails),
    limit,
    offset,
  });
});

chatsRouter.post("/:chatId/messages", async (c) => {
  const user = c.get("user");
  const chatId = c.req.param("chatId");
  const body = await c.req.json();
  const validated = MessageSchema.parse(body);
  if (validated.replyTo && !isCurrentUserTurn(chatId, user.id, validated.replyTo)) {
    return c.json({ error: "The message to answer has changed" }, HTTP_STATUS.CONFLICT);
  }
  if (validated.role === "user" && activeGenerations.has(chatId)) {
    return c.json({ error: "A response is already being generated" }, HTTP_STATUS.CONFLICT);
  }

  const messageId = validated.id || crypto.randomUUID();
  // Validate attachment ownership
  if (validated.fileIds && validated.fileIds.length > 0) {
    const userFiles = dbUtils.getFilesByIdsForUser(validated.fileIds, user.id);
    if (!userFiles || userFiles.length !== validated.fileIds.length) {
      return c.json({ error: "Invalid attachments" }, HTTP_STATUS.FORBIDDEN);
    }
  }

  const message = dbUtils.createMessage(
    messageId,
    chatId,
    user.id,
    validated.role,
    validated.content,
    validated.model || null,
    validated.fileIds?.length ? validated.fileIds : null,
    validated.metadata || null
  );

  await updateChatAfterMessage(chatId, validated);

  return c.json(
    {
      id: message.id,
      chatId: message.chat_id,
      role: message.role,
      content: message.content,
      model: message.model,
      fileIds: message.file_ids,
      metadata: message.metadata || null,
      createdAt: message.created_at,
    },
    HTTP_STATUS.CREATED
  );
});

chatsRouter.patch("/:chatId/messages/:messageId", async (c) => {
  const chatId = c.req.param("chatId");
  const revision = z
    .object({
      content: z.string().trim().max(MESSAGE_CONSTANTS.MAX_CONTENT_LENGTH),
      fileIds: z.array(z.string()).optional(),
      expectedLastId: z.string(),
      expectedLastCreatedAt: z.number().int(),
      expectedCreatedAt: z.number().int(),
      restore: z
        .object({
          after: ReplyToSchema.nullable(),
          model: z.string().nullish(),
          fileIds: z.array(z.string()),
          metadata: z.record(z.string(), z.unknown()).nullish(),
        })
        .optional(),
    })
    .parse(await c.req.json());
  if (activeGenerations.has(chatId)) {
    return c.json({ error: "A response is already being generated" }, HTTP_STATUS.CONFLICT);
  }
  const userId = c.get("user").id;
  const files = revision.fileIds ?? revision.restore?.fileIds;
  if (files?.length && dbUtils.getFilesByIdsForUser(files, userId).length !== files.length) {
    return c.json({ error: "Invalid attachments" }, HTTP_STATUS.FORBIDDEN);
  }
  const result = dbUtils.reviseUserMessage(chatId, userId, c.req.param("messageId"), revision);
  if (result.missing) return c.json({ error: "User message not found" }, HTTP_STATUS.NOT_FOUND);
  if (result.empty) return c.json({ error: "Message is empty" }, HTTP_STATUS.BAD_REQUEST);
  if (result.conflict)
    return c.json(
      { error: "The conversation has changed. Review it and try again." },
      HTTP_STATUS.CONFLICT
    );
  if (c.req.query("view") === "turns") return c.json(messageTurnPage(chatId, userId));
  return c.json({
    messages: dbUtils
      .getMessagesByChatAndUserPaginated(chatId, userId, 200, 0, true)
      .map(messageDetails),
  });
});

chatsRouter.delete("/:chatId/messages/:messageId", async (c) => {
  const user = c.get("user");
  const chatId = c.req.param("chatId");
  const messageId = c.req.param("messageId");

  const deleted = dbUtils.deleteMessageByUser(messageId, user.id, chatId);
  if (!deleted) {
    return c.json({ error: "Message not found" }, HTTP_STATUS.NOT_FOUND);
  }

  return c.json({ message: "Message deleted successfully" });
});

// =============================================================================
// Completion / Streaming
// =============================================================================

// Request validation schema for completions
const CompletionRequestSchema = z
  .object({
    model: z.string(),
    systemPromptId: z.string().default(DEFAULT_SYSTEM_PROMPT_ID),
    messages: z
      .array(
        z.object({
          id: z.string(),
          role: z.enum(["user", "assistant", "system"]),
          content: z.string(),
          fileIds: z.array(z.string()).optional(),
        })
      )
      .optional(),
    webSearch: z.boolean().optional(),
    reasoningEffort: z.enum(OPENAI_REASONING_EFFORTS).optional(),
    imageGenerationModel: z.enum(OPENAI_IMAGE_MODELS).optional(),
    memoryEnabled: z.boolean().optional().default(true),
    generationId: z.string().uuid().optional(),
    replaceMessageId: z.string().optional(),
    replyTo: ReplyToSchema.optional(),
  })
  .refine((body) => body.messages || body.replyTo || body.replaceMessageId, {
    message: "A saved turn or message history is required",
  });

async function generateChatTitle(userMessage, modelRecord, chatId) {
  const isOpenAI = modelRecord.provider_name === "openai";
  const debug = isOpenAI
    ? createOpenAIDebug({ operation: "chat_title", chatId, model: modelRecord.model_id })
    : undefined;
  try {
    const model = getModelInstance(modelRecord, decryptApiKey, debug);

    const result = await streamText({
      model,
      messages: [
        {
          role: "user",
          content: userMessage,
        },
      ],
      system:
        "Create a 2-5 word title summarizing the user's request. Return ONLY the title, no explanation.",
      maxTokens: 20,
      ...(debug && { includeRawChunks: true, experimental_transform: traceOpenAIStream(debug) }),
      ...(isOpenAI && {
        onError: ({ error }) => debug?.log("stream.error", openAIErrorFields(error)),
      }),
    });

    let title = (await result.text).trim();
    debug?.log("title.finished", { answerPreview: debug.preview(title) });

    // Remove thinking blocks if present (for models like o1)
    title = title.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

    // Clean up any quotes or asterisks from the response
    title = title.replace(/^["*]+|["*]+$/g, "").trim();

    // Ensure title is within max length
    if (title.length > UI_CONSTANTS.CHAT_TITLE_MAX_LENGTH) {
      title = title.slice(0, UI_CONSTANTS.CHAT_TITLE_MAX_LENGTH).trim();
    }

    // Fallback to sliced message if title generation fails or returns empty
    if (!title) {
      title = truncateToTitle(userMessage);
    }

    return title;
  } catch (error) {
    debug?.log("title.failed", openAIErrorFields(error));
    console.warn(
      "Title generation failed, using message slice fallback:",
      isOpenAI ? openAIErrorFields(error) : error
    );
    return truncateToTitle(userMessage);
  }
}

chatsRouter.post(
  "/:chatId/completion",
  createRateLimiter(ENDPOINT_RATE_LIMITS.COMPLETION),
  async (c) => {
    const user = c.get("user");
    const chatId = c.req.param("chatId");
    const requestedAt = Date.now();
    const startedAt = performance.now();
    let generation;
    let isOpenAI = false;
    let debug;
    let documentContainer;
    let handedOff = false;
    try {
      const body = await c.req.json();
      const validated = CompletionRequestSchema.parse(body);

      if (activeGenerations.has(chatId)) {
        return c.json({ error: "A response is already being generated" }, HTTP_STATUS.CONFLICT);
      }

      const modelId = validated.model;
      const modelRecord = dbUtils.getEnabledModelWithProvider(modelId);
      if (!modelRecord) {
        return c.json(
          { error: `Model ${modelId} is disabled or not registered` },
          HTTP_STATUS.BAD_REQUEST
        );
      }
      const replacedMessageId = validated.replaceMessageId;
      if (validated.replyTo) {
        if (
          (validated.messages && validated.messages.at(-1)?.id !== validated.replyTo.id) ||
          !isCurrentUserTurn(chatId, user.id, validated.replyTo)
        ) {
          return c.json({ error: "The message to answer has changed" }, HTTP_STATUS.CONFLICT);
        }
      }
      if (replacedMessageId) {
        const previous = dbUtils.getLatestMessage(chatId, user.id);
        if (previous?.id !== replacedMessageId || previous.role !== "assistant") {
          return c.json({ error: "The response to regenerate has changed" }, HTTP_STATUS.CONFLICT);
        }
      }

      const history =
        validated.messages ??
        dbUtils
          .getMessagesByChatAndUserPaginated(
            chatId,
            user.id,
            MESSAGE_CONSTANTS.MAX_HISTORY,
            replacedMessageId ? 1 : 0,
            true
          )
          .map(messageDetails);

      generation = {
        id: validated.generationId ?? crypto.randomUUID(),
        controller: new AbortController(),
        stream: Promise.withResolvers(),
        model: modelId,
        replacesMessageId: replacedMessageId,
      };
      isOpenAI = modelRecord.provider_name === "openai";
      debug = isOpenAI
        ? createOpenAIDebug({
            operation: "chat",
            chatId,
            generationId: generation.id,
            model: modelId,
          })
        : undefined;
      generation.debug = debug;
      activeGenerations.set(chatId, generation);
      debug?.log("chat.started", { regenerate: Boolean(replacedMessageId) });

      const model = getModelInstance(modelRecord, decryptApiKey, debug);
      const memoryRequestEnabled = validated.memoryEnabled !== false;
      const memoryEnabledForRequest = isMemoryEnabledForRequest({
        dbUtils,
        userId: user.id,
        chatId,
        requestEnabled: memoryRequestEnabled,
      });
      const memoryModel = memoryEnabledForRequest ? wrapModelWithMemory(model, dbUtils) : model;
      const systemPrompt = getSystemPrompt(validated.systemPromptId);

      const lastUserMsg = history.findLast((m) => m.role === "user");
      const previousFile = resolvePreviousFile(
        chatId,
        user.id,
        lastUserMsg?.content,
        replacedMessageId,
        { hasAttachments: lastUserMsg?.fileIds?.length, previousReply: history.at(-2) }
      );
      if (previousFile?.error) {
        return c.json({ error: previousFile.error }, HTTP_STATUS.BAD_REQUEST);
      }
      const attachmentIds = new Set(
        history.filter((m) => m.role === "user").flatMap((m) => m.fileIds || [])
      );
      if (previousFile) {
        attachmentIds.add(previousFile.id);
      }
      const allFileIds = [...attachmentIds];

      const allFiles = allFileIds.length ? dbUtils.getFilesByIdsForUser(allFileIds, user.id) : [];
      if (allFiles.length !== allFileIds.length) {
        return c.json({ error: "Invalid attachments" }, HTTP_STATUS.FORBIDDEN);
      }

      const issue = await preflightAttachments({
        files: allFiles,
        modelRecord,
        providerName: modelRecord.provider_name,
        updateFileMetadata: dbUtils.updateFileMetadata,
      });
      if (!issue.ok) {
        // Include code and formatted error details in response
        return c.json(
          {
            code: issue.code,
            error: issue.error,
            details: issue.details,
          },
          HTTP_STATUS.BAD_REQUEST
        );
      }

      const filesById = new Map(allFiles.map((f) => [f.id, f]));

      const nativeOpenAI = supportsOpenAIReasoning(modelRecord.provider_name, modelId);
      const abortSignal = AbortSignal.any([
        generation.controller.signal,
        AbortSignal.timeout(MAX_GENERATION_DURATION_MS),
      ]);
      const apiKey =
        nativeOpenAI && modelRecord.provider_encrypted_key
          ? decryptApiKey(
              modelRecord.provider_encrypted_key,
              modelRecord.provider_iv,
              modelRecord.provider_auth_tag
            )
          : "";
      let instructions = nativeOpenAI
        ? `${systemPrompt.content}\n\n${FILE_GENERATION_INSTRUCTION_V2}`
        : systemPrompt.content;
      const original = previousFile && filesById.get(previousFile.id);
      let modelHistory = history.filter((msg) => msg.role !== "assistant" || msg.content.trim());
      if (nativeOpenAI && original && getAttachmentCategory(original) !== FILE_CATEGORIES.IMAGE) {
        try {
          documentContainer = await prepareDocumentContainer(original, apiKey, abortSignal, debug);
        } catch (error) {
          if (generation.controller.signal.aborted) {
            debug?.log("stream.aborted", { reason: "user_stop" });
            return createUIMessageStreamResponse({
              stream: ReadableStream.from([{ type: "abort" }]),
            });
          }
          debug?.log("file.prepare_failed", openAIErrorFields(error));
          if (error.code === "ENOENT" || error.code === "SOURCE_CHANGED") {
            return c.json(
              { error: "이전 파일의 원본이 없거나 변경되었습니다. 원본 파일을 다시 첨부해주세요." },
              HTTP_STATUS.CONFLICT
            );
          }
          return c.json(
            {
              error:
                "이전 파일을 작업 공간에 준비할 수 없어 요청을 중단했습니다. 원본을 확인한 뒤 다시 시도해주세요.",
            },
            HTTP_STATUS.BAD_GATEWAY
          );
        }
        instructions += `\n\n${PREVIOUS_DOCUMENT_INSTRUCTION}`;
        const reference =
          "\n\n[Previous assistant output] " +
          JSON.stringify({
            filename: original.filename,
            path: documentContainer.path,
          });
        modelHistory = modelHistory.map((msg) =>
          msg !== lastUserMsg
            ? msg
            : {
                ...msg,
                content: msg.content + reference,
                fileIds: msg.fileIds?.filter((id) => id !== original.id),
              }
        );
      } else if (original && !lastUserMsg.fileIds?.includes(original.id)) {
        lastUserMsg.fileIds = [...(lastUserMsg.fileIds ?? []), original.id];
      }
      const messages = applyCacheControl(
        await convertToModelMessages(modelHistory, instructions, filesById),
        modelId
      );

      const generatedFileIds = [];
      let generatedFileDownloadFailed = false;
      let toolConfig = {};
      let toolUsageTracker;
      if (nativeOpenAI) {
        const tools = {
          webSearch: openai.tools.webSearch({}),
          codeInterpreter: openai.tools.codeInterpreter({ container: documentContainer?.id }),
        };
        const transforms = [
          createGeneratedFileTransform({
            userId: user.id,
            chatId,
            apiKey,
            fileIds: generatedFileIds,
            debug,
            onFailure: () => {
              generatedFileDownloadFailed = true;
            },
          }),
        ];
        const imageModels = dbUtils
          .getEnabledModelsByType("image")
          .filter((item) => supportsOpenAIImageComplexity(item.provider_name, item.model_id));
        const imageModel =
          imageModels.find((item) => item.model_id === validated.imageGenerationModel) ||
          imageModels.find((item) => item.is_default) ||
          imageModels[0];
        toolUsageTracker = createOpenAIToolUsageTracker({
          imageModel: imageModel?.model_id,
          record: (...args) => dbUtils.addOpenAIToolUsage(user.id, requestedAt, ...args),
        });
        if (imageModel) {
          tools.imageGeneration = openai.tools.imageGeneration({
            model: imageModel.model_id,
            outputFormat: "png",
            partialImages: 0,
          });
          transforms.push(
            createGeneratedImageTransform({
              user,
              chatId,
              prompt: lastUserMsg?.content ?? "",
              model: imageModel.model_id,
              modelDisplayName: imageModel.display_name,
              fileIds: generatedFileIds,
              debug,
            })
          );
        }
        toolConfig = { tools, experimental_transform: transforms };
        if (documentContainer) {
          toolConfig.toolChoice = { type: "tool", toolName: "codeInterpreter" };
        }
      } else if (validated.webSearch) {
        const metadata = dbUtils.getModelMetadata(modelRecord.id);
        if (metadata?.supports_tools) {
          const apiKey = dbUtils.getWebSearchApiKey();
          if (apiKey) {
            toolConfig = {
              tools: {
                webSearch: createWebSearchTool({ apiKey }),
                fetchUrl: createFetchUrlTool(),
              },
              maxSteps: WEB_SEARCH_CONSTANTS.MAX_TOOL_STEPS,
            };
          }
        }
      }

      dbUtils.updateChatModelSettings(
        chatId,
        user.id,
        modelId,
        nativeOpenAI ? validated.reasoningEffort : null
      );
      const hasAnswerText = createAnswerTextDetector();
      let ttftMs = null;
      let streamError = false;
      if (isOpenAI) dbUtils.recordOpenAIChatRequest(user.id, modelId, requestedAt);
      if (debug) {
        toolConfig.experimental_transform = [
          traceOpenAIStream(debug),
          ...(toolConfig.experimental_transform ?? []),
        ];
      }
      const stream = streamText({
        model: memoryModel,
        abortSignal,
        messages,
        maxTokens: COMPLETION_CONSTANTS.MAX_TOKENS,
        providerOptions: {
          memory: { userId: user.id, chatId, enabled: memoryRequestEnabled },
          ...(nativeOpenAI && {
            openai: {
              forceReasoning: true,
              reasoningEffort: validated.reasoningEffort,
              reasoningSummary: "auto",
            },
          }),
        },
        ...(isOpenAI && {
          onStepFinish: ({ usage }) => dbUtils.addOpenAIUsage(user.id, modelId, usage, requestedAt),
          onError: ({ error }) => debug?.log("stream.error", openAIErrorFields(error)),
        }),
        ...((debug || toolUsageTracker) && { includeRawChunks: true }),
        ...(toolUsageTracker && { onChunk: toolUsageTracker.onChunk }),
        ...(debug && {
          onAbort: () =>
            debug.log("stream.aborted", {
              reason: generation.controller.signal.aborted ? "user_stop" : "timeout",
            }),
        }),
        onFinish: async ({ text }) => {
          const canExtractMemories = isMemoryEnabledForRequest({
            dbUtils,
            userId: user.id,
            chatId,
            requestEnabled: memoryRequestEnabled,
          });
          if (canExtractMemories) {
            if (lastUserMsg && text.trim()) {
              const extractionContext = {
                operation: "memory_extraction",
                chatId,
                generationId: generation.id,
              };
              const extractionDebug = debug
                ? debug.child(extractionContext)
                : createOpenAIDebug(extractionContext);
              const configuredModel = getExtractionModel(dbUtils, decryptApiKey, extractionDebug);
              const extractionModel =
                configuredModel ||
                (debug ? getModelInstance(modelRecord, decryptApiKey, extractionDebug) : model);
              extractMemories({
                model: extractionModel,
                userMessage: lastUserMsg.content,
                assistantMessage: text,
                userId: user.id,
                chatId,
                dbUtils,
                debug: extractionDebug,
              }).catch((error) =>
                console.warn("Memory extraction failed:", openAIErrorFields(error))
              );
            }
          }
        },
        ...toolConfig,
      });

      const providerLabel = modelRecord.provider_display_name || modelRecord.provider_name;
      const response = stream.toUIMessageStreamResponse({
        generateMessageId: () => crypto.randomUUID(),
        sendSources: nativeOpenAI,
        onError: (error) => {
          streamError = true;
          console.error("Stream error:", isOpenAI ? openAIErrorFields(error) : error);
          debug?.log("chat.error", openAIErrorFields(error));
          return humanizeProviderError(error, providerLabel);
        },
        onFinish: ({ responseMessage, isAborted, finishReason }) => {
          debug?.log("chat.finished", {
            finishReason,
            isAborted,
            ttftMs,
            usage: openAIUsageFields(responseMessage.metadata?.usage),
            answerPreview: debug?.preview(
              responseMessage.parts
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("")
            ),
          });
          if (
            streamError ||
            finishReason === "error" ||
            (replacedMessageId && (isAborted || abortSignal.aborted)) ||
            !dbUtils.getChatByIdAndUser(chatId, user.id)
          ) {
            debug?.log("chat.save_skipped", {
              reason:
                streamError || finishReason === "error"
                  ? "stream_error"
                  : replacedMessageId && (isAborted || abortSignal.aborted)
                    ? "regeneration_aborted"
                    : "chat_missing",
            });
            return;
          }
          const completed = getCompletedMessage(responseMessage);
          if (!completed) {
            debug?.log("chat.save_skipped", { reason: "empty_response" });
            return;
          }
          try {
            db.transaction(() => {
              dbUtils.createMessage(
                responseMessage.id,
                chatId,
                user.id,
                "assistant",
                completed.content,
                modelId,
                completed.fileIds,
                completed.metadata
              );
              if (replacedMessageId) {
                dbUtils.deleteMessageByUser(replacedMessageId, user.id, chatId);
              }
            })();
          } catch (error) {
            debug?.log("chat.save_failed", openAIErrorFields(error));
            throw error;
          }
          debug?.log("chat.saved", {
            messageId: responseMessage.id,
            fileCount: completed.fileIds.length,
          });
        },
        messageMetadata: ({ part }) => {
          if (part.type === "text-delta" && ttftMs == null && hasAnswerText(part.text)) {
            ttftMs = Math.round(performance.now() - startedAt);
            return { stats: { ttftMs } };
          }
          if (part.type !== "finish") return undefined;
          return {
            ...(!streamError &&
              !abortSignal.aborted &&
              part.finishReason !== "error" && {
                stats: getCompletionStats(part.totalUsage, startedAt, ttftMs),
              }),
            ...(generatedFileIds.length && { fileIds: generatedFileIds }),
            ...(generatedFileDownloadFailed && { generatedFileDownloadFailed }),
            usage: {
              inputTokens: part.totalUsage?.inputTokens ?? null,
              outputTokens: part.totalUsage?.outputTokens ?? null,
              totalTokens: part.totalUsage?.totalTokens ?? null,
            },
          };
        },
      });
      const streamConnection = keepGenerationRunning(
        response,
        () => {
          activeGenerations.delete(chatId);
          void documentContainer?.dispose();
          toolUsageTracker?.finish();
        },
        debug,
        isOpenAI
      );
      generation.stream.resolve(streamConnection.reconnect);
      handedOff = true;
      return streamConnection.response;
    } catch (error) {
      console.error("Completion error:", isOpenAI ? openAIErrorFields(error) : error);
      debug?.log("chat.error", openAIErrorFields(error));
      if (error instanceof AttachmentDenialError) {
        return c.json(
          {
            code: error.issue.code,
            error: error.issue.error,
            details: error.issue.details,
          },
          HTTP_STATUS.BAD_REQUEST
        );
      }
      const mapped = mapAttachmentError(error);
      if (mapped) {
        return c.json({ code: mapped.code, error: mapped.error }, HTTP_STATUS.BAD_REQUEST);
      }
      return c.json({ error: "Completion failed" }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
    } finally {
      if (generation && !handedOff) {
        void documentContainer?.dispose();
        generation.stream.resolve(null);
        generation.controller.abort();
        activeGenerations.delete(chatId);
        debug?.log("chat.closed_before_stream");
      }
    }
  }
);

chatsRouter.delete("/:chatId/completion/:generationId", (c) => {
  const generation = activeGenerations.get(c.req.param("chatId"));
  const matched = generation?.id === c.req.param("generationId");
  generation?.debug?.log("chat.stop_requested", { matched });
  if (matched) {
    generation.controller.abort();
  }
  return c.json({ success: true });
});

chatsRouter.get("/:chatId/stream", async (c) => {
  const generation = activeGenerations.get(c.req.param("chatId"));
  if (!generation || generation.id !== c.req.query("generationId")) return c.body(null, 204);

  const reconnect = await generation.stream.promise;
  if (c.req.raw.signal.aborted) return c.body(null, 204);
  return reconnect?.() ?? c.body(null, 204);
});

chatsRouter.put("/:chatId/memory", async (c) => {
  const chatId = c.req.param("chatId");
  const { disabled } = await c.req.json();
  if (typeof disabled !== "boolean") {
    return c.json({ error: "disabled must be a boolean" }, HTTP_STATUS.BAD_REQUEST);
  }
  dbUtils.setChatMemoryDisabled(chatId, disabled);
  return c.json({ disabled });
});
