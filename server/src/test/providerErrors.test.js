import { expect, test } from "bun:test";
import { humanizeProviderError } from "../lib/providerErrors.js";
import { openAIErrorFields } from "../lib/openAIDebug.js";
import { createTestApp, db, resetDatabase, seedAdminUser, makeRequest } from "./helpers.js";
import { dbUtils } from "../lib/db.js";
import { encryptApiKey } from "../lib/encryption.js";

const streamError = {
  type: "error",
  sequence_number: 1,
  error: {
    type: "service_unavailable_error",
    code: "server_is_overloaded",
    message: "Our servers are currently overloaded. Please try again later.",
    param: null,
  },
};

test("extracts the message from an OpenAI Responses error event", () => {
  expect(humanizeProviderError(streamError, "OpenAI (GPT)")).toBe(
    "OpenAI (GPT) request failed: Our servers are currently overloaded. Please try again later."
  );
  expect(humanizeProviderError({ response: { error: streamError.error } }, "OpenAI (GPT)")).toBe(
    "OpenAI (GPT) request failed: Our servers are currently overloaded. Please try again later."
  );
});

test("retains normal errors and maps nested errors to the existing messages", () => {
  expect(humanizeProviderError(new Error("Service unavailable"), "OpenAI")).toBe(
    "OpenAI request failed: Service unavailable"
  );
  expect(humanizeProviderError("Service unavailable", "OpenAI")).toBe(
    "OpenAI request failed: Service unavailable"
  );
  expect(humanizeProviderError({ error: { message: "Rate limit exceeded" } }, "OpenAI")).toBe(
    "OpenAI rate limit hit. Wait a moment and try again."
  );
  expect(humanizeProviderError({ statusCode: 401, error: { message: "Rejected" } }, "OpenAI")).toBe(
    "OpenAI rejected the API key. Check it in Settings → Connections."
  );
  expect(humanizeProviderError({}, "OpenAI")).not.toContain("[object Object]");
});

test("records structured OpenAI error fields without the message text", () => {
  expect(openAIErrorFields(streamError)).toEqual({
    errorType: "service_unavailable_error",
    errorCode: "server_is_overloaded",
    param: null,
    status: undefined,
  });
  expect(openAIErrorFields({ statusCode: 400, response: { error: streamError.error } })).toEqual({
    errorType: "service_unavailable_error",
    errorCode: "server_is_overloaded",
    param: null,
    status: 400,
  });
  expect(JSON.stringify(openAIErrorFields(streamError))).not.toContain(streamError.error.message);
});

test("a streaming overload error reaches the chat UI and diagnostic logs", async () => {
  resetDatabase();
  const app = createTestApp();
  const { user, cookie } = await seedAdminUser(app);
  const { encryptedKey, iv, authTag } = encryptApiKey("sk-error-fixture");
  const providerId = dbUtils.createProvider(
    "openai",
    "OpenAI (GPT)",
    "official",
    null,
    encryptedKey,
    iv,
    authTag
  );
  dbUtils.createModel(providerId, "gpt-6-luna", "GPT-6 Luna", true);
  dbUtils.createChat("error-chat", user.id);

  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const originalDebug = process.env.OPENAI_DEBUG;
  const logs = [];
  process.env.OPENAI_DEBUG = "1";
  console.info = (line) => logs.push(JSON.parse(line));
  globalThis.fetch = async () =>
    new Response(`data: ${JSON.stringify(streamError)}\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    });
  try {
    const response = await makeRequest(app, "POST", "/api/chats/error-chat/completion", {
      cookie,
      body: {
        model: "gpt-6-luna",
        messages: [{ id: "diagnostic", role: "user", content: "Diagnostic request" }],
      },
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(streamError.error.message);
    expect(body).not.toContain("[object Object]");
    expect(logs.find((entry) => entry.event === "chat.error")).toMatchObject({
      errorType: "service_unavailable_error",
      errorCode: "server_is_overloaded",
    });
    expect(logs.find((entry) => entry.event === "response.error")).toMatchObject({
      errorCode: "server_is_overloaded",
    });
    expect(
      db.query("SELECT COUNT(*) AS count FROM messages WHERE role='assistant'").get().count
    ).toBe(0);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
    if (originalDebug === undefined) delete process.env.OPENAI_DEBUG;
    else process.env.OPENAI_DEBUG = originalDebug;
  }
});
