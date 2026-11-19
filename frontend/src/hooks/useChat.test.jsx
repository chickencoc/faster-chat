import { act, cleanup, renderHook } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import { useChat } from "./useChat";
import { useChatPersistence } from "./useChatPersistence";
import { useChatStream } from "./useChatStream";

vi.mock("./useChatPersistence", () => ({ useChatPersistence: vi.fn() }));
vi.mock("./useChatStream", () => ({ useChatStream: vi.fn() }));

afterEach(cleanup);

test("keeps a failed save available for retry with its original attachments and id", async () => {
  const saveUserMessage = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
  const send = vi.fn();
  useChatPersistence.mockReturnValue({
    saveUserMessage,
    reviseUserMessage: vi.fn().mockResolvedValue(null),
    messages: [],
  });
  useChatStream.mockReturnValue({ messages: [], clearError: vi.fn(), send });
  const { result } = renderHook(() => useChat({ id: "chat" }));
  await act(async () => result.current.submitMessage({ content: "first", fileIds: ["file"] }));
  const failed = result.current.messages[0];
  expect(failed).toMatchObject({ unsaved: true, content: "first", fileIds: ["file"] });
  await act(async () =>
    result.current.submitMessage({ content: "edited", fileIds: failed.fileIds, target: failed })
  );
  expect(saveUserMessage.mock.calls[1][0]).toMatchObject({
    id: failed.id,
    content: "edited",
    fileIds: ["file"],
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(result.current.messages).toEqual([]);
});

test("stopping during the first save prevents the completion request and allows another send", async () => {
  let finishSave;
  const save = new Promise((resolve) => {
    finishSave = resolve;
  });
  const saveUserMessage = vi.fn().mockReturnValueOnce(save).mockResolvedValue(undefined);
  const send = vi.fn().mockResolvedValue(undefined);
  useChatPersistence.mockReturnValue({ saveUserMessage });
  useChatStream.mockReturnValue({ send, stop: vi.fn(), clearError: vi.fn(), status: "ready" });

  const { result } = renderHook(() => useChat({ id: "chat-1" }));
  let firstSend;
  act(() => {
    firstSend = result.current.submitMessage({ content: "First message" });
  });
  expect(result.current.stop).toBeTypeOf("function");
  act(() => result.current.stop());
  await act(async () => {
    finishSave();
    await firstSend;
  });
  expect(send).not.toHaveBeenCalled();
  expect(result.current.stop).toBeUndefined();

  await act(async () => result.current.submitMessage({ content: "Second message" }));
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: "Second message" }));
});
