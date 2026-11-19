import { toCanonicalMessage } from "@/lib/messageShape";
import { toast } from "sonner";
import { useRef, useState } from "preact/hooks";
import { useChatPersistence } from "./useChatPersistence";
import { useChatStream } from "./useChatStream";

export function useChat({
  id: chatId,
  model,
  reasoningEffort,
  imageGenerationModel,
  webSearchEnabled,
  memoryEnabled,
}) {
  const [input, setInput] = useState("");
  const [inputFiles, setInputFiles] = useState([]);
  const [isStarting, setIsStarting] = useState(false);
  const [unsaved, setUnsaved] = useState([]);
  const pendingSend = useRef(null);

  const {
    chat,
    messages: persistedMessages,
    isChatLoading,
    isChatError,
    isSaving,
    saveUserMessage,
    reviseUserMessage,
    refreshMessages,
  } = useChatPersistence(chatId);

  const stream = useChatStream({
    chatId,
    model,
    reasoningEffort,
    imageGenerationModel,
    webSearchEnabled,
    memoryEnabled,
    persistedMessages,
    generationId: chat?.generationId,
    generationModel: chat?.generationModel,
    generationReplacesMessageId: chat?.generationReplacesMessageId,
    refreshMessages,
  });

  async function submitMessage({ content, fileIds = [], metadata, target, generateImage }) {
    const trimmedContent = content.trim();
    if (!trimmedContent && fileIds.length === 0) return false;
    if (!chatId || pendingSend.current || stream.isStreaming || isSaving) return false;

    const pending = { cancelled: false };
    pendingSend.current = pending;
    setIsStarting(true);
    const lastStored = persistedMessages?.at(-1);
    const outgoing = {
      id: target?.unsaved ? target.id : crypto.randomUUID(),
      content: trimmedContent,
      fileIds,
      createdAt: Date.now(),
      model: generateImage ? undefined : model,
      metadata,
    };
    if (!target) {
      setInput("");
      setInputFiles([]);
    }
    stream.clearError();

    try {
      const history = target ? await reviseUserMessage(target, trimmedContent) : null;
      let saved;
      if (history) {
        saved = history.at(-1);
      } else {
        try {
          saved = await saveUserMessage(outgoing, chatId);
        } catch (error) {
          const failed = {
            ...toCanonicalMessage({ ...outgoing, role: "user" }),
            createdAt: target?.createdAt ?? outgoing.createdAt,
            unsaved: true,
            after: target
              ? target.after
              : lastStored
                ? { id: lastStored.id, createdAt: lastStored.createdAt }
                : null,
          };
          setUnsaved((old) => [...old.filter((msg) => msg.id !== failed.id), failed]);
          throw error;
        }
      }
      if (target) setUnsaved((old) => old.filter((msg) => msg.createdAt < target.createdAt));
      if (pending.cancelled) return true;
      setIsStarting(false);
      if (generateImage) generateImage({ id: saved.id, createdAt: saved.createdAt });
      else if (history) await stream.answerFromHistory(history);
      else await stream.send({ ...outgoing, createdAt: saved?.createdAt ?? outgoing.createdAt });
      return true;
    } catch (err) {
      toast.error(err.message || "Could not send message");
      if (err.status === 409) await refreshMessages();
      return false;
    } finally {
      pendingSend.current = null;
      setIsStarting(false);
    }
  }

  function stop() {
    if (pendingSend.current) {
      pendingSend.current.cancelled = true;
      setIsStarting(false);
    }
    return stream.stop();
  }

  function handleSubmit(e, content = input) {
    e.preventDefault();
    return submitMessage({ content, fileIds: inputFiles.map((f) => f.id) });
  }

  function handleInputChange(e) {
    setInput(e.target.value);
  }

  const isLoading = (chatId && isChatLoading) || isSaving || isStarting || stream.isStreaming;

  const appendFiles = (files) => setInputFiles((prev) => [...prev, ...files]);
  const removeFile = (fileId) => setInputFiles((prev) => prev.filter((f) => f.id !== fileId));
  const clearFiles = () => setInputFiles([]);

  return {
    messages: unsaved.length
      ? [
          ...stream.messages,
          ...unsaved.filter((item) => !stream.messages.some((msg) => msg.id === item.id)),
        ].sort((a, b) => a.createdAt - b.createdAt)
      : stream.messages,
    input,
    setInput,
    inputFiles,
    appendFiles,
    removeFile,
    clearFiles,
    handleInputChange,
    handleSubmit,
    submitMessage,
    isLoading,
    isChatError,
    error: stream.error,
    clearError: stream.clearError,
    currentChat: chat,
    stop: isStarting || stream.isStreaming ? stop : undefined,
    regenerate: stream.isStreaming ? undefined : stream.regenerate,
    status: stream.status,
  };
}
