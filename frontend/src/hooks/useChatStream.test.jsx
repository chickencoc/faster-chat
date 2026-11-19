import { act, renderHook, waitFor } from "@testing-library/preact";
import { expect, test, vi } from "vitest";
import { useChatStream } from "./useChatStream";

vi.mock("@/state/useAuthState", () => ({ useAuthState: (select) => select({ user: { id: 1 } }) }));
vi.mock("@/state/useUiState", () => ({
  useUiState: { getState: () => ({ rememberModel: vi.fn() }) },
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

test("sends only the revised history to the completion endpoint", async () => {
  const message = (id, role, content, fileIds = []) => ({
    id,
    role,
    content,
    createdAt: 123,
    parts: [{ type: "text", text: content }],
    fileIds,
  });
  const first = message("first", "user", "Prior message");
  const revised = message("target", "user", "Edited text", ["attachment"]);
  const fetchStream = vi.fn(
    async () =>
      new Response(
        'data: {"type":"start","messageId":"new-answer"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\ndata: [DONE]\n\n'
      )
  );
  vi.stubGlobal("fetch", fetchStream);
  try {
    const { result } = renderHook(() =>
      useChatStream({
        chatId: "room",
        model: "selected-model",
        refreshMessages: vi.fn(),
        persistedMessages: [
          first,
          message("target", "user", "Original"),
          message("old", "assistant", "Deleted"),
        ],
      })
    );
    await act(async () => result.current.answerFromHistory([first, revised]));
    const [url, options] = fetchStream.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(url).toBe("/api/chats/room/completion");
    expect(body.replyTo).toEqual({ id: "target", createdAt: 123 });
    expect(body.replaceMessageId).toBeUndefined();
    expect(body.messages.map((m) => m.content)).toEqual(["Prior message", "Edited text"]);
    expect(body.messages.at(-1).fileIds).toEqual(["attachment"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("reconnects on tab return and displays replayed progress and live text", async () => {
  const encoder = new TextEncoder();
  let streamController;
  const stream = new ReadableStream({
    start: (controller) => {
      streamController = controller;
    },
  });
  const fetchStream = vi
    .fn(async () => new Response(stream))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.stubGlobal("fetch", fetchStream);
  const refreshMessages = vi.fn();
  const { result, unmount } = renderHook(() =>
    useChatStream({
      chatId: "chat",
      model: "selected-model",
      generationId: "running",
      generationModel: "original-model",
      persistedMessages: [],
      refreshMessages,
    })
  );

  function send(...chunks) {
    streamController.enqueue(
      encoder.encode(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(""))
    );
  }

  try {
    await waitFor(() => expect(fetchStream).toHaveBeenCalledTimes(1));
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(fetchStream).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(fetchStream).toHaveBeenCalledTimes(2));
    expect(fetchStream).toHaveBeenCalledWith(
      "/api/chats/chat/stream?generationId=running",
      expect.objectContaining({ method: "GET" })
    );
    act(() =>
      send(
        { type: "start", messageId: "answer" },
        { type: "reasoning-start", id: "reasoning" },
        { type: "reasoning-delta", id: "reasoning", delta: "Checking context." },
        { type: "reasoning-end", id: "reasoning" },
        { type: "tool-input-start", toolCallId: "search", toolName: "webSearch" },
        { type: "text-start", id: "text" },
        { type: "text-delta", id: "text", delta: "Earlier. " }
      )
    );
    await waitFor(() =>
      expect(result.current.messages[0]).toMatchObject({
        id: "answer",
        model: "original-model",
        parts: expect.arrayContaining([
          expect.objectContaining({ type: "reasoning", text: "Checking context." }),
          expect.objectContaining({ type: "tool-webSearch", toolCallId: "search" }),
          expect.objectContaining({ type: "text", text: "Earlier. " }),
        ]),
      })
    );
    act(() => send({ type: "text-delta", id: "text", delta: "Live." }));
    await waitFor(() => {
      expect(result.current.messages[0].parts.find((part) => part.type === "text")?.text).toBe(
        "Earlier. Live."
      );
    });
    act(() => {
      send({ type: "text-end", id: "text" }, { type: "finish", finishReason: "stop" });
      streamController.close();
    });
    await waitFor(() => expect(refreshMessages).toHaveBeenCalled());
  } finally {
    unmount();
    visibility.mockRestore();
    vi.unstubAllGlobals();
  }
});
