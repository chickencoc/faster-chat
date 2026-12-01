import { fireEvent, render, within } from "@testing-library/preact";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MessageList from "./MessageList";
import { afterEach, expect, test, vi } from "vitest";
import MessageItem from "./MessageItem";
import { useThemeStore } from "@/state/useThemeStore";

afterEach(() => vi.useRealTimers());

test("shows the total duration beside the model only after completion, even with token stats off", () => {
  const previous = useThemeStore.getState().showTokenStats;
  useThemeStore.setState({ showTokenStats: false });
  try {
    const message = { role: "assistant", model: "Test model", parts: [] };
    const view = render(<MessageItem message={message} isStreaming />);
    const model = view.getByText("Test model");
    expect(model.nextElementSibling).toBeNull();
    const reply = {
      ...message,
      parts: [{ type: "text", text: "Hello" }],
      metadata: { stats: { ttftMs: 2400, durationMs: 9000 } },
    };
    view.rerender(<MessageItem message={reply} isStreaming />);
    expect(model.nextElementSibling).toBeNull();
    view.rerender(<MessageItem message={reply} />);
    expect(model.nextElementSibling.textContent).toBe("Completed in 9.0s");
    view.rerender(<MessageItem message={{ ...reply, metadata: { stats: { ttftMs: 2400 } } }} />);
    expect(model.nextElementSibling).toBeNull();
  } finally {
    useThemeStore.setState({ showTokenStats: previous });
  }
});

test.each([
  ["2026-11-20T10:57", "2026-11-20T18:00", "Today at 10:57 AM"],
  ["2026-11-19T23:57", "2026-11-20T00:01", "Yesterday at 11:57 PM"],
  ["2026-11-14T10:57", "2026-11-20T18:00", "Saturday at 10:57 AM"],
  ["2026-11-13T23:57", "2026-11-20T00:01", "Nov 13 at 11:57 PM"],
  ["2025-12-31T10:07", "2026-01-01T00:01", "Dec 31, 2025 at 10:07 AM"],
])("shows the send time for %s above the user message", (sent, now, expected) => {
  vi.setSystemTime(new Date(now));
  const sentAt = new Date(sent);
  const parts = [{ type: "text", text: "Hello" }];
  const { container, rerender } = render(
    <MessageItem message={{ role: "user", createdAt: sentAt.getTime(), parts }} />
  );
  const time = container.querySelector("time");
  expect(time.textContent).toBe(expected);
  expect(time.dateTime).toBe(sentAt.toISOString());
  expect(time.nextElementSibling.textContent).toContain("Hello");

  rerender(<MessageItem message={{ role: "assistant", createdAt: sentAt.getTime(), parts }} />);
  expect(container.querySelector("time")).toBeNull();
});

test("copies the written text and requires confirmation for edits and failed-message retries", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const first = {
    id: "1",
    role: "user",
    parts: [{ type: "text", text: "**original**\nsecond line" }],
  };
  const second = { id: "2", role: "user", parts: [{ type: "text", text: "answered" }] };
  const answer = { id: "3", role: "assistant", parts: [{ type: "text", text: "done" }] };
  const onResend = vi.fn().mockResolvedValue(true);
  try {
    const view = render(<MessageList messages={[first, second, answer]} onResend={onResend} />);
    fireEvent.click(view.getAllByRole("button", { name: "Copy message" })[0]);
    expect(writeText).toHaveBeenCalledWith("**original**\nsecond line");
    fireEvent.click(view.getAllByRole("button", { name: "Edit message" })[0]);
    const editor = view.getByRole("textbox", { name: "Edit message" });
    expect(editor.value).toBe("**original**\nsecond line");
    fireEvent.input(editor, { target: { value: "edited" } });
    fireEvent.click(view.getByRole("button", { name: "Send" }));
    const dialog = within(view.getByRole("dialog", { name: "Resend message" }));
    expect(
      dialog.getByText("All messages and replies after this message will be deleted.")
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(onResend).not.toHaveBeenCalled();
    expect(editor.value).toBe("edited");
    fireEvent.click(view.getByRole("button", { name: "Send" }));
    fireEvent.click(view.getByRole("button", { name: "Delete and resend" }));
    expect(onResend).toHaveBeenCalledWith(first, "edited");
    fireEvent.click(view.getByRole("button", { name: "Resend message" }));
    fireEvent.click(view.getByRole("button", { name: "Delete and resend" }));
    expect(onResend).toHaveBeenLastCalledWith(first, "**original**\nsecond line");
    view.rerender(<MessageList messages={[first]} onResend={onResend} status="streaming" />);
    expect(view.queryByRole("button", { name: "Resend message" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("links sandbox downloads to their own saved files and lists them under Files", async () => {
  const client = new QueryClient();
  for (const [id, filename] of [
    ["a", "보고서 (1).pdf"],
    ["b", "other.csv"],
  ]) {
    client.setQueryData(["file", id], { id, filename, meta: { type: "generated-document" } });
  }
  const parts = [
    {
      type: "text",
      text: "[PDF 파일 다운로드](sandbox:/mnt/data/%EB%B3%B4%EA%B3%A0%EC%84%9C%20%281%29.pdf) [missing](sandbox:/mnt/data/missing.pdf) [external](https://example.com/other.csv)",
    },
  ];
  const view = render(
    <QueryClientProvider client={client}>
      <MessageItem message={{ role: "assistant", parts, fileIds: ["b", "a"] }} />
    </QueryClientProvider>
  );
  const list = within(await view.findByRole("region", { name: "Files" }));
  const chip = list.getByTitle("보고서 (1).pdf");
  const inline = view.getByRole("link", { name: "PDF 파일 다운로드" });
  expect(inline.href).toBe(chip.href);
  expect(inline.pathname).toBe("/api/files/a/content");
  expect(inline.download).toBe("보고서 (1).pdf");
  expect(list.getByTitle("other.csv").pathname).toBe("/api/files/b/content");
  expect(view.queryByRole("link", { name: "missing" })).toBeNull();
  expect(view.getByRole("link", { name: "external" }).href).toBe("https://example.com/other.csv");
  view.unmount();
  client.clear();
});
