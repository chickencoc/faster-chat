import { act, cleanup, renderHook } from "@testing-library/preact";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useChat } from "./useChat";
import { useChatPersistence } from "./useChatPersistence";
import { useChatStream } from "./useChatStream";
import { useChatQuote } from "@/state/useChatQuote";

vi.mock("./useChatPersistence", () => ({ useChatPersistence: vi.fn() }));
vi.mock("./useChatStream", () => ({ useChatStream: vi.fn() }));

let persistence, stream, upload;
beforeEach(() => {
  useChatQuote.setState({ quote: null });
  persistence = {
    messages: [],
    saveUserMessage: vi.fn().mockResolvedValue({ createdAt: 1 }),
    reviseUserMessage: vi.fn(),
  };
  stream = {
    messages: [],
    clearError: vi.fn(),
    send: vi.fn(),
    answerFromHistory: vi.fn(),
    stop: vi.fn(),
  };
  upload = vi.fn(async () => new Response(JSON.stringify({ id: "long-text" })));
  vi.stubGlobal("fetch", upload);
  useChatPersistence.mockReturnValue(persistence);
  useChatStream.mockReturnValue(stream);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("automatically attaches the complete long input alongside existing files", async () => {
  useChatQuote.getState().addQuote("chat", "Selected context");
  const content = "가".repeat(100_000) + "\n마지막 요청도 보존해주세요.";
  const { result } = renderHook(() => useChat({ id: "chat", model: "gpt-6-luna" }));
  await act(async () => {
    expect(await result.current.submitMessage({ content, fileIds: ["original"] })).toBe(true);
  });
  expect(upload).toHaveBeenCalledTimes(1);
  const body = upload.mock.calls[0][1].body;
  expect(body.get("source")).toBe("long-message");
  const file = body.get("file");
  expect(file.name).toMatch(/\.txt$/);
  expect(file.type).toBe("text/plain");
  const storedText = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(file);
  });
  expect(storedText).toBe(content);
  const message = persistence.saveUserMessage.mock.calls[0][0];
  expect(message.content.length).toBeLessThanOrEqual(100_000);
  expect(message.fileIds).toEqual(["original", "long-text"]);
  expect(stream.send).toHaveBeenCalledWith(expect.objectContaining({ fileIds: message.fileIds }));
  expect(useChatQuote.getState().quote).toBeNull();
});

test("keeps a message at the 100,000-character boundary as normal text", async () => {
  const content = "x".repeat(100_000);
  const { result } = renderHook(() => useChat({ id: "chat" }));
  await act(async () => result.current.submitMessage({ content }));
  expect(upload).not.toHaveBeenCalled();
  expect(persistence.saveUserMessage).toHaveBeenCalledWith(
    expect.objectContaining({ content, fileIds: [] }),
    "chat"
  );
});

test("keeps the draft and existing attachments when the automatic upload fails", async () => {
  useChatQuote.getState().addQuote("chat", "Selected context");
  upload.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: "Upload failed" }), { status: 400 })
  );
  const content = "x".repeat(100_001);
  const { result } = renderHook(() => useChat({ id: "chat" }));
  act(() => {
    result.current.setInput(content);
    result.current.appendFiles([{ id: "original" }]);
  });
  await act(async () => {
    expect(await result.current.handleSubmit({ preventDefault() {} })).toBe(false);
  });
  expect(result.current.input).toBe(content);
  expect(result.current.inputFiles).toEqual([{ id: "original" }]);
  expect(persistence.saveUserMessage).not.toHaveBeenCalled();
  expect(stream.send).not.toHaveBeenCalled();
  expect(useChatQuote.getState().quote.items[0].text).toBe("Selected context");
});

test("includes the automatic TXT when editing an existing message", async () => {
  const target = { id: "old", fileIds: ["original"] };
  const history = [{ ...target, content: "Updated", fileIds: ["original", "long-text"] }];
  persistence.reviseUserMessage.mockResolvedValueOnce(history);
  const { result } = renderHook(() => useChat({ id: "chat" }));
  await act(async () => {
    await result.current.submitMessage({
      content: "x".repeat(100_001),
      fileIds: target.fileIds,
      target,
    });
  });
  expect(persistence.reviseUserMessage).toHaveBeenCalledWith(target, expect.any(String), [
    "original",
    "long-text",
  ]);
  expect(persistence.saveUserMessage).not.toHaveBeenCalled();
  expect(stream.answerFromHistory).toHaveBeenCalledWith(history);
});

test("stopping an automatic upload prevents saving and model execution", async () => {
  let finish;
  upload.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const { result } = renderHook(() => useChat({ id: "chat" }));
  let sending;
  act(() => {
    sending = result.current.submitMessage({ content: "x".repeat(100_001) });
  });
  act(() => result.current.stop());
  await act(async () => {
    finish(new Response(JSON.stringify({ id: "long-text" })));
    await sending;
  });
  expect(persistence.saveUserMessage).not.toHaveBeenCalled();
  expect(stream.send).not.toHaveBeenCalled();
});

test("a failed save can retry the uploaded TXT without uploading again", async () => {
  persistence.saveUserMessage.mockRejectedValueOnce(new Error("offline"));
  persistence.reviseUserMessage.mockResolvedValueOnce(null);
  const { result } = renderHook(() => useChat({ id: "chat" }));
  await act(async () => result.current.submitMessage({ content: "x".repeat(100_001) }));
  const failed = result.current.messages[0];
  expect(failed.fileIds).toEqual(["long-text"]);
  expect(failed.unsaved).toBe(true);
  await act(async () =>
    result.current.submitMessage({
      content: failed.content,
      fileIds: failed.fileIds,
      target: failed,
    })
  );
  expect(upload).toHaveBeenCalledTimes(1);
  expect(stream.send).toHaveBeenCalledTimes(1);
});
