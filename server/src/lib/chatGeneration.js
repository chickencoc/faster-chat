import { openAIErrorFields } from "./openAIDebug.js";

const MAX_CLIENT_BUFFER_BYTES = 256 * 1024;
const MAX_REPLAY_BYTES = 4 * 1024 * 1024;

export function keepGenerationRunning(response, onDone, debug, isOpenAI = false) {
  const reader = response.body.getReader();
  const clients = new Set();
  let replay = [];
  let replayBytes = 0;
  let closed = false;

  function connect(reconnect = false) {
    if (closed || (reconnect && !replay)) return null;
    let client;
    const body = new ReadableStream(
      {
        start(controller) {
          client = controller;
          if (reconnect) for (const chunk of replay) controller.enqueue(chunk);
          clients.add(controller);
        },
        cancel() {
          clients.delete(client);
          debug?.log("client.detached", { reason: "browser_disconnected" });
        },
      },
      {
        highWaterMark: MAX_CLIENT_BUFFER_BYTES + (reconnect ? replayBytes : 0),
        size: (chunk) => chunk.byteLength,
      }
    );
    const headers = new Headers(response.headers);
    headers.set("X-Accel-Buffering", "no");
    return new Response(body, { status: response.status, headers });
  }

  async function drain() {
    let drained = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (replay) {
          replayBytes += value.byteLength;
          if (replayBytes > MAX_REPLAY_BYTES) replay = null;
          else replay.push(value);
        }
        for (const client of clients) {
          if (client.desiredSize < value.byteLength) {
            clients.delete(client);
            debug?.log("client.detached", { reason: "buffer_limit" });
            client.close();
          } else {
            client.enqueue(value);
          }
        }
      }
      drained = true;
      for (const client of clients) client.close();
    } catch (error) {
      for (const client of clients) client.error(error);
      console.error("Chat completion stream failed:", isOpenAI ? openAIErrorFields(error) : error);
    } finally {
      closed = true;
      replay = null;
      reader.releaseLock();
      try {
        onDone();
      } finally {
        debug?.log("stream.closed", { drained, clientAttached: clients.size > 0 });
        clients.clear();
      }
    }
  }

  const original = connect();
  void drain();
  return { response: original, reconnect: () => connect(true) };
}

export function getCompletedMessage(message, { startedAt, ttftMs }) {
  const content = message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  const fileIds = message.metadata?.fileIds ?? [];
  const generatedFileDownloadFailed = message.metadata?.generatedFileDownloadFailed;
  if (!content.trim() && !fileIds.length && !generatedFileDownloadFailed) return null;

  const toolParts = message.parts
    .filter(
      (part) =>
        part.type === "source-url" || (part.type === "tool-invocation" && part.state === "result")
    )
    .map(({ providerMetadata, ...part }) => part);
  const reasoning = message.parts
    .filter((part) => part.type === "reasoning" && part.text.trim())
    .map((part) => part.text);

  const usage = message.metadata?.usage;
  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
  const generationMs = Math.max(1, durationMs - (ttftMs ?? 0));
  const stats = usage?.outputTokens
    ? {
        inputTokens: usage.inputTokens ?? null,
        outputTokens: usage.outputTokens,
        ttftMs,
        durationMs,
        tokensPerSecond: Math.round((usage.outputTokens * 10000) / generationMs) / 10,
      }
    : null;

  return {
    content,
    fileIds,
    metadata: {
      ...(toolParts.length && { toolParts }),
      ...(reasoning.length && { reasoning }),
      ...(generatedFileDownloadFailed && { generatedFileDownloadFailed }),
      ...(stats && { stats }),
    },
  };
}
