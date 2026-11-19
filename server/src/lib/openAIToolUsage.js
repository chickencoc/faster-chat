import { OPENAI_IMAGE_MODELS } from "@faster-chat/shared";

const WEB_SEARCH_COST = 0.01;

export function estimateOpenAIImageCost(model, usage, { textOnly = false } = {}) {
  if (!OPENAI_IMAGE_MODELS.includes(model)) return null;

  const input = usage?.input_tokens;
  const details = usage?.input_tokens_details;
  const text = details?.text_tokens ?? (textOnly ? input : undefined);
  const image = details?.image_tokens ?? (textOnly ? 0 : undefined);
  const output = usage?.output_tokens_details?.image_tokens ?? usage?.output_tokens;
  if (![text, image, output].every(isCount) || (isCount(input) && text + image !== input)) {
    return null;
  }

  const cached = usage.cached_tokens_details ?? details?.cached_tokens_details;
  const cachedTotal = usage.cached_tokens ?? details?.cached_tokens;
  const cachedText = cached?.cached_text_tokens ?? (image === 0 ? cachedTotal : undefined) ?? 0;
  const cachedImage = cached?.cached_image_tokens ?? (text === 0 ? cachedTotal : undefined) ?? 0;
  if (!isCount(cachedText) || !isCount(cachedImage) || cachedText > text || cachedImage > image) {
    return null;
  }

  return (
    (5 * (text - cachedText) +
      1.25 * cachedText +
      8 * (image - cachedImage) +
      2 * cachedImage +
      30 * output) /
    1_000_000
  );
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function createOpenAIToolUsageTracker({ imageModel, record }) {
  const images = new Set();
  const finishedResponses = new Set();
  let searchCount = 0;

  function countImage(item) {
    if (item?.type === "image_generation_call" && item.id && item.result) images.add(item.id);
  }

  function finish(response) {
    if (response?.id && finishedResponses.has(response.id)) return;
    if (response?.id) finishedResponses.add(response.id);
    if (Array.isArray(response?.output)) {
      for (const item of response.output) countImage(item);
    }
    if (searchCount) {
      record("webSearch", searchCount, searchCount * WEB_SEARCH_COST, false);
      searchCount = 0;
    }

    const imageUsage = response?.tool_usage?.image_gen;
    if (images.size || imageUsage?.output_tokens > 0 || imageUsage?.input_tokens > 0) {
      const cost =
        imageUsage?.output_tokens > 0 ? estimateOpenAIImageCost(imageModel, imageUsage) : null;
      record("image", images.size, cost, !images.size);
    }
    images.clear();
  }

  return {
    onChunk({ chunk }) {
      if (chunk.type !== "raw") return;
      const event = chunk.rawValue;
      const item = event?.item;
      if (
        event?.type === "response.output_item.added" &&
        item?.type === "web_search_call" &&
        item.status === "in_progress"
      ) {
        searchCount += 1;
      }
      if (event?.type === "response.output_item.done") countImage(item);
      if (["response.completed", "response.incomplete", "response.failed"].includes(event?.type)) {
        finish(event.response);
      }
    },
    finish,
  };
}
