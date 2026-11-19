const characters = new Intl.Segmenter();
const apiKeyLabel = "[API key]";

export function openAIErrorFields(error) {
  const detail = error?.error ?? error?.response?.error ?? error;
  const status = error?.statusCode ?? error?.status ?? detail?.statusCode ?? detail?.status;
  return {
    errorType: detail?.type ?? error?.name,
    errorCode: detail?.code,
    param: detail?.param,
    status: Number.isInteger(status) ? status : undefined,
  };
}

export function createOpenAIDebug(context) {
  if (process.env.OPENAI_DEBUG !== "1") return undefined;

  const started = performance.now();
  const traceId = crypto.randomUUID();
  let apiKey;
  let attempt = 0;
  let clientRequestId;
  let requestId;

  function redact(value) {
    const masked = value.replace(/\bBearer\s+[\w.+/=-]+|\bsk-[\w-]+/gi, apiKeyLabel);
    return apiKey ? masked.replaceAll(apiKey, apiKeyLabel) : masked;
  }

  function preview(value) {
    if (typeof value !== "string" || !value) return undefined;
    const masked = redact(value);
    let result = "";
    let length = 0;
    for (const { segment } of characters.segment(masked)) {
      if (length++ === 10) break;
      result += segment;
    }
    const keyStart = masked.lastIndexOf(apiKeyLabel, result.length - 1);
    if (keyStart >= 0 && keyStart + apiKeyLabel.length > result.length) {
      result = result.slice(0, keyStart);
    }
    return `${result}...`;
  }

  function log(event, fields) {
    console.info(
      JSON.stringify(
        {
          scope: "openai_debug",
          time: new Date().toISOString(),
          event,
          traceId,
          ...context,
          attempt: attempt || undefined,
          clientRequestId,
          requestId,
          elapsedMs: Math.round(performance.now() - started),
          ...fields,
        },
        (_, value) => (typeof value === "string" ? redact(value) : value)
      )
    );
  }

  async function fetchWithLog(input, init, fields) {
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    apiKey = authorization?.replace(/^Bearer\s+/i, "");
    const id = crypto.randomUUID();
    headers.set("X-Client-Request-Id", id);
    const currentAttempt = ++attempt;
    clientRequestId = id;
    requestId = undefined;
    const startedFetch = performance.now();
    const { pathname } = new URL(input);
    log("http.request", {
      method: init?.method ?? "GET",
      path: pathname,
      authorization: authorization ? apiKeyLabel : undefined,
      ...(fields ? fields(preview) : summarizeRequest(init?.body, preview)),
    });

    try {
      const response = await fetch(input, { ...init, headers });
      const upstreamId = response.headers.get("x-request-id") ?? undefined;
      if (currentAttempt === attempt) requestId = upstreamId;
      log("http.headers", {
        attempt: currentAttempt,
        clientRequestId: id,
        requestId: upstreamId,
        path: pathname,
        status: response.status,
        openAIProcessingMs: response.headers.get("openai-processing-ms") ?? undefined,
        headersMs: Math.round(performance.now() - startedFetch),
      });
      return response;
    } catch (error) {
      log("http.error", {
        attempt: currentAttempt,
        clientRequestId: id,
        requestId: undefined,
        path: pathname,
        ...openAIErrorFields(error),
      });
      throw error;
    }
  }

  return {
    log,
    preview,
    fetch: fetchWithLog,
    get requested() {
      return attempt > 0;
    },
    child: (fields) => createOpenAIDebug({ ...context, parentTraceId: traceId, ...fields }),
  };
}

function summarizeRequest(body, preview) {
  if (typeof body !== "string") return {};
  let request;
  try {
    request = JSON.parse(body);
  } catch {
    return {};
  }
  if (!request || typeof request !== "object") return {};
  const input = Array.isArray(request.input) ? request.input : [];
  const user = input.findLast((item) => item?.role === "user");
  const prompt =
    typeof user?.content === "string"
      ? user.content
      : Array.isArray(user?.content)
        ? user.content.find((part) => part?.type === "input_text")?.text
        : undefined;
  return {
    model: request.model,
    stream: request.stream === true,
    reasoningEffort: request.reasoning?.effort,
    maxOutputTokens: request.max_output_tokens,
    tools: Array.isArray(request.tools) ? request.tools.map((tool) => tool?.type) : undefined,
    inputCount: input.length,
    attachmentCount: input.reduce(
      (count, item) =>
        count +
        (Array.isArray(item?.content)
          ? item.content.filter(
              (part) => part?.type === "input_image" || part?.type === "input_file"
            ).length
          : 0),
      0
    ),
    promptPreview: preview(prompt),
  };
}

export function openAIUsageFields(usage) {
  return (
    usage && {
      inputTokens: usage.input_tokens ?? usage.inputTokens,
      outputTokens: usage.output_tokens ?? usage.outputTokens,
      totalTokens: usage.total_tokens ?? usage.totalTokens,
      cachedInputTokens:
        usage.input_tokens_details?.cached_tokens ?? usage.inputDetails?.cacheReadTokens,
      reasoningTokens:
        usage.output_tokens_details?.reasoning_tokens ?? usage.outputDetails?.reasoningTokens,
      textInputTokens: usage.input_tokens_details?.text_tokens,
      imageInputTokens: usage.input_tokens_details?.image_tokens,
      imageOutputTokens: usage.output_tokens_details?.image_tokens,
    }
  );
}

const toolStatus =
  /^response\.(web_search_call|image_generation_call|code_interpreter_call)\.(in_progress|searching|generating|interpreting|completed)$/;
const terminalEvents = new Set(["response.completed", "response.incomplete", "response.failed"]);
const toolItemTypes = new Set([
  "web_search_call",
  "image_generation_call",
  "code_interpreter_call",
]);

export function traceOpenAIStream(debug) {
  return () => {
    let responseId;
    let firstText = true;
    let firstReasoning = true;
    return new TransformStream({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        if (chunk.type !== "raw") return;
        const event = chunk.rawValue;
        if (!event?.type) return;
        const { type, response } = event;
        if (type === "response.created") {
          responseId = response?.id;
          firstText = firstReasoning = true;
        }
        const fields = {
          type,
          responseId: response?.id ?? responseId,
          sequence: event.sequence_number,
        };
        if (terminalEvents.has(type)) {
          const text = Array.isArray(response?.output)
            ? response.output
                .flatMap((item) =>
                  item?.type === "message" && Array.isArray(item.content)
                    ? item.content
                        .filter((part) => part?.type === "output_text")
                        .map((part) => part.text)
                    : []
                )
                .join("")
            : undefined;
          debug.log("response.finished", {
            ...fields,
            status: response?.status,
            incompleteReason: response?.incomplete_details?.reason,
            errorCode: response?.error?.code,
            answerPreview: debug.preview(text),
            usage: openAIUsageFields(response?.usage),
            imageUsage: openAIUsageFields(response?.tool_usage?.image_gen),
            webSearchRequests: response?.tool_usage?.web_search?.num_requests,
          });
        } else if (type === "response.output_text.delta" && firstText) {
          firstText = false;
          debug.log("response.progress", { ...fields, itemId: event.item_id });
        } else if (type === "response.reasoning_summary_text.delta" && firstReasoning) {
          firstReasoning = false;
          debug.log("response.progress", { ...fields, itemId: event.item_id });
        } else if (
          type === "response.created" ||
          type === "response.in_progress" ||
          toolStatus.test(type)
        ) {
          debug.log("response.progress", {
            ...fields,
            status: response?.status,
            itemId: event.item_id,
          });
        } else if (
          (type === "response.output_item.added" || type === "response.output_item.done") &&
          toolItemTypes.has(event.item?.type)
        ) {
          debug.log("response.progress", {
            ...fields,
            itemType: event.item.type,
            itemId: event.item.id,
            status: event.item.status,
          });
        } else if (type === "error") {
          debug.log("response.error", { ...fields, ...openAIErrorFields(event) });
        }
      },
    });
  };
}
