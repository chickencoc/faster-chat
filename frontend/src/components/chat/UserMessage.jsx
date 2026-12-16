import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Copy, Pencil, RotateCw } from "lucide-preact";
import { toast } from "sonner";
import Modal from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { MarkdownContent } from "@/components/markdown/MarkdownRenderer";
import { formatMessageTime } from "@/lib/formatters";
import { extractTextContent, imagePromptPrefix } from "@/lib/messageUtils";
import MessageAttachment from "./MessageAttachment";

const iconClass =
  "text-theme-text-muted cursor-pointer rounded-md p-2 transition-colors duration-75 enabled:hover:bg-theme-surface-strong enabled:hover:text-theme-text disabled:cursor-not-allowed disabled:opacity-50";

const cancelClass = "data-[hover]:bg-theme-surface-strong data-[active]:bg-theme-surface-strong";

const COLLAPSED_HEIGHT = 650;

function QuestionText({ content }) {
  const textRef = useRef(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const text = textRef.current;
    const measure = () => setOverflows(text.offsetHeight > COLLAPSED_HEIGHT);
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div className="overflow-hidden" style={{ maxHeight: expanded ? "none" : COLLAPSED_HEIGHT }}>
        <div
          ref={textRef}
          data-chat-message-text
          className="user-message-text flow-root font-medium wrap-anywhere">
          <MarkdownContent content={content} />
        </div>
      </div>
      {overflows && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="text-theme-text-muted hover:text-theme-text mt-2 block cursor-pointer text-sm font-medium hover:underline">
          {expanded ? "Close..." : "Show More..."}
        </button>
      )}
    </>
  );
}

export default function UserMessage({ message, onResend, canRetry }) {
  const [draft, setDraft] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const editorRef = useRef(null);
  const content = extractTextContent(message);
  const original = content.slice(imagePromptPrefix(message).length);
  const sentAt = message.createdAt != null ? new Date(message.createdAt) : null;
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (!editing) return;
    const editor = editorRef.current;
    let width = editor.clientWidth;
    resizeEditor(editor);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (editor.clientWidth === width) return;
      width = editor.clientWidth;
      resizeEditor(editor);
    });
    observer.observe(editor);
    return () => observer.disconnect();
  }, [editing]);

  function resizeEditor(editor) {
    editor.style.height = "auto";
    editor.style.height = `${editor.scrollHeight + editor.offsetHeight - editor.clientHeight}px`;
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(original);
      toast.success("Copied");
    } catch {
      toast.error("Could not copy message");
    }
  }

  function askToSend() {
    setConfirmation({ send: onResend, message, text: draft ?? original });
  }

  async function confirmSend() {
    setConfirmation(null);
    if (!onResend) return;
    setDraft(null);
    if (!(await confirmation.send(confirmation.message, confirmation.text))) setDraft(draft);
  }

  return (
    <div data-message-id={message.id} className="mb-8 flex w-full flex-col items-end">
      {Number.isFinite(sentAt?.getTime()) && (
        <time
          dateTime={sentAt.toISOString()}
          className="text-theme-text-muted mb-2 w-full text-center text-xs">
          {formatMessageTime(sentAt)}
        </time>
      )}
      <div className={`max-w-[85%] min-w-0 ${editing ? "w-full" : ""}`}>
        <div
          className="bg-theme-surface text-theme-text rounded-lg rounded-tr-none p-3 leading-relaxed"
          style={{ boxShadow: "var(--shadow-depth-sm)" }}>
          {message.fileIds?.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {message.fileIds.map((id) => (
                <MessageAttachment key={id} fileId={id} />
              ))}
            </div>
          )}
          {editing ? (
            <>
              <textarea
                ref={editorRef}
                autoFocus
                aria-label="Edit message"
                value={draft}
                onInput={(event) => {
                  setDraft(event.currentTarget.value);
                  resizeEditor(event.currentTarget);
                }}
                rows={3}
                className="border-theme-border bg-theme-canvas block max-h-[60dvh] min-h-28 w-full resize-none rounded-xl border px-3 py-2 font-[family-name:var(--theme-font-chat)] text-[length:var(--theme-font-size-chat)] outline-none"
              />
              <div className="mt-2 flex justify-end gap-2 [--radius-xl:9999px]">
                <Button
                  type="button"
                  outline
                  className={cancelClass}
                  onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  color="theme"
                  disabled={!onResend || (!draft.trim() && !message.fileIds?.length)}
                  onClick={askToSend}>
                  Send
                </Button>
              </div>
            </>
          ) : (
            <QuestionText content={content} />
          )}
        </div>
        {!editing && (
          <div className="mt-1 flex justify-end gap-1">
            <button
              type="button"
              aria-label="Copy message"
              title="Copy message"
              className={iconClass}
              onClick={copy}>
              <Copy size={16} />
            </button>
            <button
              type="button"
              aria-label="Edit message"
              title="Edit message"
              className={iconClass}
              disabled={!onResend}
              onClick={() => setDraft(original)}>
              <Pencil size={16} />
            </button>
            {canRetry && (
              <button
                type="button"
                aria-label="Resend message"
                title="Resend message"
                className={iconClass}
                disabled={!onResend}
                onClick={askToSend}>
                <RotateCw size={16} />
              </button>
            )}
          </div>
        )}
      </div>
      {confirmation && (
        <Modal title="Resend message" onClose={() => setConfirmation(null)}>
          <p className="border-theme-red/20 bg-theme-red/10 text-theme-red rounded-xl border p-3 text-sm leading-relaxed">
            All messages and replies after this message will be deleted.
          </p>
          <div className="mt-4 flex flex-wrap justify-end gap-2 [--radius-xl:9999px]">
            <Button
              type="button"
              outline
              className={cancelClass}
              onClick={() => setConfirmation(null)}>
              Cancel
            </Button>
            <Button type="button" color="red" disabled={!onResend} onClick={confirmSend}>
              Delete and resend
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
