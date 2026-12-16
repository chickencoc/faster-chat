import { Hono } from "hono";
import { readFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { generateText } from "ai";
import {
  IMAGE_GENERATION,
  supportsImageToImage,
  REVERSE_PROMPT_LENGTHS,
  OPENAI_IMAGE_COMPLEXITIES,
  supportsOpenAIImageComplexity,
} from "@faster-chat/shared";
import { dbUtils } from "../lib/db.js";
import { ensureSession } from "../middleware/auth.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { HTTP_STATUS } from "../lib/httpStatus.js";
import { ENDPOINT_RATE_LIMITS } from "../lib/constants.js";
import { ensureGeneratedDirectory, saveGeneratedImage } from "../lib/generatedImages.js";
import { resolvePreviousFile } from "../lib/generatedFiles.js";
import { generateImageForProvider } from "../lib/imageProviderFactory.js";
import { estimateOpenAIImageCost } from "../lib/openAIToolUsage.js";
import { createOpenAIDebug, openAIErrorFields, openAIUsageFields } from "../lib/openAIDebug.js";
import { getModelInstance } from "../lib/providerFactory.js";
import {
  buildReversePromptSystemPrompt,
  ENHANCE_PROMPT_SYSTEM_PROMPT,
} from "../lib/promptEngineering.js";
import { runWithConcurrency } from "../lib/concurrency.js";
import { decryptApiKey } from "../lib/encryption.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_ROOT = path.resolve(__dirname, "../../..");
const MAX_CONCURRENT_GENERATIONS = 3;

export const imagesRouter = new Hono();

// Apply auth middleware to all routes
imagesRouter.use("/*", ensureSession);

function normalizeProviderError(error, isOpenAI) {
  const message = (error?.message || "").toLowerCase();

  if (message.includes("invalid api token") || message.includes("authentication")) {
    return "Invalid API key";
  }

  if (message.includes("rate limit")) {
    return "Rate limit exceeded. Please try again later.";
  }

  console.error("Image generation failed:", isOpenAI ? openAIErrorFields(error) : error);
  return "Image generation failed";
}

// Resolves a chat model the same way chats.js does (enabled model + provider +
// decrypted key) and gates on metadata.supports_vision. Reverse-prompt needs
// vision by definition; enhancement is text→text but shares this gate so both
// tools expose one model picker and one rule in the UI. Returns the model
// instance or an error message for a 400.
function resolveVisionModel(modelId, operation) {
  const modelRecord = dbUtils.getEnabledModelWithProvider(modelId);
  if (!modelRecord) {
    return { error: `Model ${modelId} is disabled or not registered` };
  }
  if (!modelRecord.supports_vision) {
    return {
      error: `Model ${modelId} does not support vision. Choose a vision-capable chat model.`,
    };
  }
  const isOpenAI = modelRecord.provider_name === "openai";
  const debug = isOpenAI ? createOpenAIDebug({ operation, model: modelId }) : undefined;
  return { model: getModelInstance(modelRecord, decryptApiKey, debug), debug, isOpenAI };
}

imagesRouter.post("/generate", createRateLimiter(ENDPOINT_RATE_LIMITS.IMAGE_GEN), async (c) => {
  const user = c.get("user");
  const requestedAt = Date.now();
  const body = await c.req.json();
  const {
    prompt,
    aspectRatio = IMAGE_GENERATION.DEFAULT_ASPECT_RATIO,
    chatId,
    modelId,
    numImages = IMAGE_GENERATION.DEFAULT_NUM_IMAGES,
    referenceFileIds: providedReferences,
    complexity,
  } = body;

  if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
    return c.json({ error: "Prompt is required" }, HTTP_STATUS.BAD_REQUEST);
  }

  if (!IMAGE_GENERATION.ASPECT_RATIOS.includes(aspectRatio)) {
    return c.json(
      { error: `Invalid aspect ratio. Allowed: ${IMAGE_GENERATION.ASPECT_RATIOS.join(", ")}` },
      HTTP_STATUS.BAD_REQUEST
    );
  }

  if (!Number.isInteger(numImages) || numImages < 1 || numImages > IMAGE_GENERATION.MAX_IMAGES) {
    return c.json(
      { error: `numImages must be an integer between 1 and ${IMAGE_GENERATION.MAX_IMAGES}` },
      HTTP_STATUS.BAD_REQUEST
    );
  }

  const imageModels = modelId ? [] : dbUtils.getEnabledModelsByType("image");
  const selectedModelId =
    modelId || (imageModels.find((item) => item.is_default) || imageModels[0])?.model_id;
  const model = selectedModelId ? dbUtils.getEnabledModelWithProvider(selectedModelId) : null;
  if (!model || model.model_type !== "image") {
    return c.json({ error: "No enabled image model found" }, HTTP_STATUS.BAD_REQUEST);
  }
  const providerName = model.provider_name;
  const modelIdentifier = model.model_id;
  if (
    complexity !== undefined &&
    (!supportsOpenAIImageComplexity(providerName, modelIdentifier) ||
      !OPENAI_IMAGE_COMPLEXITIES.includes(complexity))
  ) {
    return c.json(
      { error: "Unsupported image complexity for this model" },
      HTTP_STATUS.BAD_REQUEST
    );
  }
  const modelDisplayName = model.display_name;
  const baseUrl = model.provider_base_url;
  const apiKey = model.provider_encrypted_key
    ? decryptApiKey(model.provider_encrypted_key, model.provider_iv, model.provider_auth_tag)
    : undefined;

  if (!apiKey && !baseUrl) {
    return c.json(
      { error: "Image generation is not configured. Please add a provider with image models." },
      HTTP_STATUS.BAD_REQUEST
    );
  }

  let references = null;
  const previousFile =
    !providedReferences && typeof chatId === "string"
      ? resolvePreviousFile(chatId, user.id, prompt)
      : null;
  if (previousFile?.error) {
    return c.json({ error: previousFile.error }, HTTP_STATUS.BAD_REQUEST);
  }
  const referenceFileIds = providedReferences ?? (previousFile ? [previousFile.id] : null);
  if (referenceFileIds) {
    if (
      !Array.isArray(referenceFileIds) ||
      referenceFileIds.length === 0 ||
      referenceFileIds.length > IMAGE_GENERATION.MAX_REFERENCE_IMAGES
    ) {
      return c.json(
        {
          error: `referenceFileIds must be an array of 1 to ${IMAGE_GENERATION.MAX_REFERENCE_IMAGES} file ids`,
        },
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const referenceFiles = dbUtils.getFilesByIdsForUser(referenceFileIds, user.id);
    if (referenceFiles.length !== referenceFileIds.length) {
      return c.json({ error: "A reference file was not found" }, HTTP_STATUS.NOT_FOUND);
    }

    const nonImage = referenceFiles.find((file) => !file.mime_type?.startsWith("image/"));
    if (nonImage) {
      return c.json(
        { error: `Reference file ${nonImage.filename} is not an image` },
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const modelMetadata = model ? { supports_image_to_image: model.supports_image_to_image } : null;
    if (!supportsImageToImage(providerName, modelMetadata, modelIdentifier)) {
      return c.json(
        {
          error: `Model ${modelIdentifier} does not support image-to-image editing. Remove the reference images or choose a model that does.`,
        },
        HTTP_STATUS.BAD_REQUEST
      );
    }

    references = [];
    for (const file of referenceFiles) {
      const buffer = await readFile(path.join(PROJECT_ROOT, file.path));
      references.push({ buffer, mimeType: file.mime_type });
    }
  }

  if (typeof chatId === "string") {
    dbUtils.updateChatModelSettings(chatId, user.id, modelIdentifier, complexity, "image");
  }

  const trimmedPrompt = prompt.trim();
  const batchDebug =
    providerName === "openai"
      ? createOpenAIDebug({
          operation: "image_batch",
          chatId: typeof chatId === "string" ? chatId : undefined,
          model: modelIdentifier,
        })
      : undefined;
  batchDebug?.log("image.batch_started", { imageCount: numImages });
  if (providerName === "openai") {
    dbUtils.recordOpenAIChatRequest(user.id, modelIdentifier, requestedAt);
  }
  const tasks = Array.from({ length: numImages }, (_, index) => async () => {
    const debug = batchDebug?.child({
      operation: references ? "image_edit" : "image_generation",
      index,
    });
    let image;
    try {
      image = await generateImageForProvider(providerName, apiKey, {
        prompt: trimmedPrompt,
        aspectRatio,
        model: modelIdentifier,
        baseUrl,
        references,
        complexity,
        ...(debug && { debug }),
      });
    } catch (error) {
      debug?.log("image.failed", openAIErrorFields(error));
      return { index, error: normalizeProviderError(error, providerName === "openai") };
    }
    if (providerName === "openai") {
      const cost = estimateOpenAIImageCost(modelIdentifier, image.usage, { textOnly: !references });
      dbUtils.addOpenAIToolUsage(user.id, requestedAt, "image", 1, cost);
    }
    return { index, image, debug };
  });

  const results = await runWithConcurrency(tasks, MAX_CONCURRENT_GENERATIONS);

  await ensureGeneratedDirectory();
  const images = [];
  const failures = [];
  for (const result of results) {
    if (result.error) {
      failures.push({ index: result.index, error: result.error });
      continue;
    }

    let record;
    try {
      record = await saveGeneratedImage({
        user,
        buffer: result.image.buffer,
        mimeType: result.image.mimeType,
        prompt: trimmedPrompt,
        model: modelIdentifier,
        modelDisplayName,
        aspectRatio,
        source: providerName,
        chatId,
        referenceIds: referenceFileIds,
      });
    } catch (error) {
      result.debug?.log("image.save_failed", openAIErrorFields(error));
      throw error;
    }

    if (!record) {
      result.debug?.log("image.save_failed", { reason: "missing_file_record" });
      failures.push({ index: result.index, error: "Failed to save generated image" });
      continue;
    }

    images.push(record);
    result.debug?.log("image.saved", { fileId: record.id });
  }

  batchDebug?.log("image.batch_finished", {
    savedCount: images.length,
    failedCount: failures.length,
  });
  if (images.length === 0) {
    return c.json(
      { error: "All image generations failed", images, failures },
      HTTP_STATUS.BAD_GATEWAY
    );
  }

  return c.json({ images, failures });
});

imagesRouter.get("/gallery", async (c) => {
  const user = c.get("user");
  const files = dbUtils.getGeneratedFiles(user.id);

  const images = files.map((file) => ({
    id: file.id,
    filename: file.filename,
    mimeType: file.mime_type,
    createdAt: file.created_at,
    isFavorite: !!file.is_favorite,
    size: file.size,
    prompt: file.meta?.prompt ?? null,
    model: file.meta?.model ?? null,
    modelDisplayName: file.meta?.modelDisplayName ?? null,
    aspectRatio: file.meta?.aspectRatio ?? null,
    source: file.meta?.source ?? null,
    chatId: file.meta?.chatId ?? null,
    generatedAt: file.meta?.generatedAt ?? null,
  }));

  return c.json({ images });
});

imagesRouter.post("/gallery/:fileId/favorite", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("fileId");

  const file = dbUtils.getFileByIdAndUser(fileId, user.id);
  if (!file) {
    return c.json({ error: "File not found" }, HTTP_STATUS.NOT_FOUND);
  }

  const isFavorite = dbUtils.toggleFileFavorite(fileId);
  return c.json({ id: fileId, isFavorite });
});

imagesRouter.get("/status", async (c) => {
  const models = dbUtils.getEnabledModelsByType("image");
  const model = models.find((item) => item.is_default) || models[0];
  return c.json({
    available: !!model,
    model: model?.model_id ?? null,
    modelDisplayName: model?.display_name ?? null,
  });
});

imagesRouter.post(
  "/reverse-prompt",
  createRateLimiter(ENDPOINT_RATE_LIMITS.IMAGE_GEN),
  async (c) => {
    const user = c.get("user");
    const body = await c.req.json();
    const { fileId, length = "standard", modelId } = body;

    if (!modelId) {
      return c.json({ error: "modelId is required" }, HTTP_STATUS.BAD_REQUEST);
    }

    const file = dbUtils.getFileByIdAndUser(fileId, user.id);
    if (!file) {
      return c.json({ error: "File not found" }, HTTP_STATUS.NOT_FOUND);
    }
    if (!file.mime_type?.startsWith("image/")) {
      return c.json({ error: `File ${file.filename} is not an image` }, HTTP_STATUS.BAD_REQUEST);
    }
    if (!REVERSE_PROMPT_LENGTHS[length]) {
      return c.json(
        { error: `length must be one of: ${Object.keys(REVERSE_PROMPT_LENGTHS).join(", ")}` },
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const {
      model,
      debug,
      isOpenAI,
      error: modelError,
    } = resolveVisionModel(modelId, "reverse_prompt");
    if (modelError) {
      return c.json({ error: modelError }, HTTP_STATUS.BAD_REQUEST);
    }

    let buffer;
    try {
      buffer = await readFile(path.join(PROJECT_ROOT, file.path));
    } catch {
      return c.json({ error: "File content is not available" }, HTTP_STATUS.NOT_FOUND);
    }

    try {
      const { text, finishReason, usage } = await generateText({
        model,
        system: buildReversePromptSystemPrompt(length),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe this image as a reusable generation prompt." },
              { type: "image", image: buffer },
            ],
          },
        ],
        maxTokens: 2000,
      });
      debug?.log("response.finished", {
        finishReason,
        usage: openAIUsageFields(usage),
        answerPreview: debug.preview(text),
      });
      return c.json({ prompt: text.trim() });
    } catch (error) {
      console.error("Reverse prompt failed:", isOpenAI ? openAIErrorFields(error) : error);
      debug?.log("response.error", openAIErrorFields(error));
      return c.json({ error: "Reverse prompt failed. Please try again." }, HTTP_STATUS.BAD_GATEWAY);
    }
  }
);

imagesRouter.post(
  "/enhance-prompt",
  createRateLimiter(ENDPOINT_RATE_LIMITS.IMAGE_GEN),
  async (c) => {
    const body = await c.req.json();
    const { prompt, modelId } = body;

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return c.json({ error: "Prompt is required" }, HTTP_STATUS.BAD_REQUEST);
    }
    if (!modelId) {
      return c.json({ error: "modelId is required" }, HTTP_STATUS.BAD_REQUEST);
    }

    const {
      model,
      debug,
      isOpenAI,
      error: modelError,
    } = resolveVisionModel(modelId, "enhance_prompt");
    if (modelError) {
      return c.json({ error: modelError }, HTTP_STATUS.BAD_REQUEST);
    }

    try {
      const { text, finishReason, usage } = await generateText({
        model,
        system: ENHANCE_PROMPT_SYSTEM_PROMPT,
        messages: [{ role: "user", content: prompt.trim() }],
        maxTokens: 1500,
      });
      debug?.log("response.finished", {
        finishReason,
        usage: openAIUsageFields(usage),
        answerPreview: debug.preview(text),
      });
      return c.json({ prompt: text.trim() });
    } catch (error) {
      console.error("Prompt enhancement failed:", isOpenAI ? openAIErrorFields(error) : error);
      debug?.log("response.error", openAIErrorFields(error));
      return c.json(
        { error: "Prompt enhancement failed. Please try again." },
        HTTP_STATUS.BAD_GATEWAY
      );
    }
  }
);
