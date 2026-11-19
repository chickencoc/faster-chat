import { DefaultChatTransport } from "ai";
import { useChat as useAIChat } from "@ai-sdk/react";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { deduplicateMessages, ensureTimestamp } from "@/lib/messageUtils";
import { chatsClient } from "@/lib/chatsClient";
import { useAuthState } from "@/state/useAuthState";
import { useUiState } from "@/state/useUiState";
import { MESSAGE_CONSTANTS } from "@faster-chat/shared";
import { useQueryClient } from "@tanstack/react-query";
import { chatKeys } from "./queryKeys";

function trimMessageHistory(messages) {
  return messages.slice(-MESSAGE_CONSTANTS.MAX_HISTORY).filter((message) => {
    if (message.role !== "assistant") return true;
    if (!message.parts?.length) return false;
    return message.parts.some((part) => part.type === "text" && part.text.trim().length > 0);
  });
}

function formatMessagesForTransport(messages) {
  const pruned = trimMessageHistory(messages);
  return pruned.map((message) => ({
    id: message.id ?? crypto.randomUUID(),
    role: message.role,
    content: (message.parts ?? []).map((part) => (part.type === "text" ? part.text : "")).join(""),
    fileIds: message.fileIds || [],
  }));
}

export function useChatStream({
  chatId,
  model,
  reasoningEffort,
  imageGenerationModel,
  webSearchEnabled,
  memoryEnabled,
  persistedMessages,
  generationId,
  generationModel,
  generationReplacesMessageId,
  refreshMessages,
}) {
  const userId = useAuthState((state) => state.user?.id);
  const queryClient = useQueryClient();
  const modelRef = useRef(model);
  modelRef.current = model;
  const openAIOptions = useRef(null);
  openAIOptions.current = { reasoningEffort, imageGenerationModel };

  const webSearchRef = useRef(webSearchEnabled);
  webSearchRef.current = webSearchEnabled;

  const memoryEnabledRef = useRef(memoryEnabled);
  memoryEnabledRef.current = memoryEnabled;

  const persistedMessagesRef = useRef(persistedMessages);
  persistedMessagesRef.current = persistedMessages;

  const messageTimestampsRef = useRef(new Map());
  const regeneratingId = useRef(null);
  const localJob = useRef(null);
  const resumption = useRef(null);
  const attemptedGeneration = useRef(null);
  const observedGeneration = useRef(generationId);

  useEffect(() => {
    if (observedGeneration.current && !generationId) {
      refreshMessages();
    }
    observedGeneration.current = generationId;
  }, [generationId, refreshMessages]);

  const formattedMessages = (persistedMessages ?? []).map((msg) =>
    ensureTimestamp(msg, messageTimestampsRef)
  );

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: `/api/chats/${chatId}/completion`,
        prepareReconnectToStreamRequest: ({ requestMetadata }) => ({
          api: `/api/chats/${chatId}/stream?${new URLSearchParams({ generationId: requestMetadata })}`,
        }),
        fetch: async (input, init) => {
          if (init.method === "GET") {
            const signal = resumption.current?.controller.signal;
            try {
              return await fetch(input, { ...init, signal });
            } catch (error) {
              if (signal?.aborted) return new Response(null, { status: 204 });
              throw error;
            }
          }
          const response = await fetch(input, init);
          if (response.ok) {
            const job = localJob.current;
            if (job?.stopRequested) {
              chatsClient.stopCompletion(chatId, job.id).catch((err) => {
                console.error("Failed to stop response", err);
              });
            }
            queryClient.invalidateQueries({
              queryKey: chatKeys.detail(userId, chatId),
              exact: true,
            });
          }
          return response;
        },
        prepareSendMessagesRequest: ({ messages: outgoingMessages, trigger }) => {
          const persistedForTransport = (persistedMessagesRef.current ?? []).map((msg) => ({
            id: msg.id,
            role: msg.role,
            parts: [{ type: "text", text: msg.content ?? "" }],
            fileIds: msg.fileIds || [],
          }));

          const persistedIds = new Set(persistedForTransport.map((m) => m.id));
          const newMessages = (outgoingMessages ?? []).filter((m) => !persistedIds.has(m.id));
          const normalized = formatMessagesForTransport(
            trigger === "regenerate-message"
              ? outgoingMessages
              : [...persistedForTransport, ...newMessages]
          );
          useUiState.getState().rememberModel(userId, "text", modelRef.current);

          return {
            body: {
              model: modelRef.current,
              generationId: localJob.current?.id,
              ...(regeneratingId.current
                ? { replaceMessageId: regeneratingId.current }
                : { replyTo: localJob.current?.replyTo }),
              ...openAIOptions.current,
              systemPromptId: "default",
              messages: normalized,
              webSearch: webSearchRef.current,
              memoryEnabled: memoryEnabledRef.current,
            },
          };
        },
      }),
    [chatId, queryClient, userId]
  );

  const {
    messages: streamingMessages,
    setMessages,
    sendMessage,
    regenerate,
    resumeStream,
    status,
    error,
    clearError,
  } = useAIChat({
    id: chatId,
    messages: [],
    transport,
    onFinish: ({ isDisconnect }) => {
      if (isDisconnect && localJob.current && !localJob.current.stopRequested) {
        attemptedGeneration.current = null;
      }
      localJob.current = null;
      refreshMessages();
      queryClient.invalidateQueries({ queryKey: chatKeys.detail(userId, chatId) });
    },
  });

  const isLocallyStreaming = status === "streaming" || status === "submitted";
  const isStreaming = isLocallyStreaming || Boolean(generationId);

  useEffect(() => {
    return () => resumption.current?.controller.abort();
  }, [chatId]);

  useEffect(() => {
    if (!generationId || isLocallyStreaming) return;

    function reconnect() {
      if (localJob.current || resumption.current?.pending) return;
      attemptedGeneration.current = generationId;
      resumption.current?.controller.abort();
      const connection = {
        controller: new AbortController(),
        model: generationModel,
        replacesMessageId: generationReplacesMessageId,
        pending: true,
      };
      resumption.current = connection;
      setMessages([]);
      void resumeStream({ metadata: generationId }).finally(() => {
        connection.pending = false;
      });
    }

    function reconnectWhenVisible() {
      if (document.visibilityState === "visible") reconnect();
    }

    if (generationId !== attemptedGeneration.current) reconnect();
    document.addEventListener("visibilitychange", reconnectWhenVisible);
    return () => document.removeEventListener("visibilitychange", reconnectWhenVisible);
  }, [
    generationId,
    generationModel,
    generationReplacesMessageId,
    isLocallyStreaming,
    resumeStream,
    setMessages,
  ]);

  const streamingMessagesWithModel = streamingMessages.map((msg) => ({
    ...ensureTimestamp(msg, messageTimestampsRef),
    model: msg.role === "assistant" ? (resumption.current?.model ?? modelRef.current) : msg.model,
    fileIds: msg.fileIds ?? msg.metadata?.fileIds,
  }));

  const messages = isLocallyStreaming
    ? deduplicateMessages([...formattedMessages, ...streamingMessagesWithModel]).filter(
        (message) =>
          message.id !== (resumption.current?.replacesMessageId ?? regeneratingId.current)
      )
    : formattedMessages;

  async function send({ id, content, fileIds = [], createdAt }) {
    if (localJob.current) return;
    const message = {
      id: id || crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: content }],
      createdAt: createdAt ?? Date.now(),
    };
    if (fileIds.length > 0) message.fileIds = fileIds;
    messageTimestampsRef.current.set(message.id, message.createdAt);
    localJob.current = {
      id: crypto.randomUUID(),
      stopRequested: false,
      replyTo: { id: message.id, createdAt: message.createdAt },
    };
    attemptedGeneration.current = localJob.current.id;
    resumption.current = null;
    setMessages(formattedMessages);
    await sendMessage(message);
  }

  async function answerFromHistory(history) {
    const previous = history.at(-1);
    if (!previous || isStreaming || localJob.current) return;
    regeneratingId.current = previous.role === "assistant" ? previous.id : null;
    setMessages(history);
    localJob.current = {
      id: crypto.randomUUID(),
      stopRequested: false,
      replyTo:
        previous.role === "user" ? { id: previous.id, createdAt: previous.createdAt } : undefined,
    };
    attemptedGeneration.current = localJob.current.id;
    resumption.current = null;
    try {
      await regenerate({ messageId: previous.id });
    } finally {
      regeneratingId.current = null;
    }
  }

  async function stop() {
    const job = localJob.current;
    if (job) job.stopRequested = true;
    const targetId = job?.id ?? generationId;
    if (!targetId) return;
    try {
      await chatsClient.stopCompletion(chatId, targetId);
    } catch (err) {
      console.error("Failed to stop response", err);
    } finally {
      queryClient.invalidateQueries({ queryKey: chatKeys.detail(userId, chatId), exact: true });
    }
  }

  return {
    messages,
    send,
    regenerate: () => answerFromHistory(formattedMessages),
    answerFromHistory,
    stop,
    status: isStreaming && !isLocallyStreaming ? "submitted" : status,
    error,
    clearError,
    isStreaming,
  };
}
