import {
  useChatQuery,
  useMessagesQuery,
  useCreateMessageMutation,
  mergeLatestMessagePage,
} from "./useChatsQuery";
import { useQueryClient } from "@tanstack/react-query";
import { chatsClient } from "@/lib/chatsClient";
import { useAuthState } from "@/state/useAuthState";
import { chatKeys } from "./queryKeys";
import { toCanonicalMessage } from "@/lib/messageShape";
import { useChatNavigation } from "./useChatNavigation";

export function useChatPersistence(chatId) {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id);
  const { data: chat, isLoading: isChatLoading, isError: isChatError } = useChatQuery(chatId);
  const {
    data: messages,
    before,
    loadOlderMessages,
    isFetchingOlderMessages,
    isLoading: isLoadingMessages,
    refetch: refreshMessages,
  } = useMessagesQuery(chatId);
  const createMessageMutation = useCreateMessageMutation();
  const { finishDraft } = useChatNavigation();

  async function reviseUserMessage(message, content, fileIds) {
    const key = chatKeys.messages(userId, chatId);
    let latest = messages?.at(-1);
    if (message.unsaved && !latest) {
      let history;
      try {
        history = await chatsClient.getMessages(chatId);
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
      await queryClient.fetchQuery({
        queryKey: chatKeys.detail(userId, chatId),
        queryFn: () => chatsClient.getChat(chatId),
        staleTime: 0,
      });
      queryClient.setQueryData(key, history);
      await finishDraft(chatId);
      queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
      latest = history.messages.at(-1);
      if (!latest) return null;
      if (latest.id !== message.id || history.messages.length !== 1 || history.nextCursor) {
        throw new Error("The conversation has changed. Review it and try again.");
      }
      message = latest;
    }
    const response = await chatsClient.reviseMessage(chatId, message.id, {
      content,
      ...(fileIds && { fileIds }),
      expectedLastId: latest.id,
      expectedLastCreatedAt: latest.createdAt,
      expectedCreatedAt: message.createdAt,
      ...(message.unsaved && {
        restore: {
          after: message.after,
          model: message.model,
          fileIds: message.fileIds,
          metadata: message.metadata,
        },
      }),
    });
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData(key, (old) => mergeLatestMessagePage(old, response));
    queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
    return response.messages.map(toCanonicalMessage);
  }

  async function saveUserMessage(
    { id, content, fileIds = [], createdAt, model, metadata },
    currentChatId
  ) {
    const message = {
      id,
      role: "user",
      content,
      fileIds,
      createdAt,
      model,
      metadata,
    };

    return createMessageMutation.mutateAsync({ chatId: currentChatId, message });
  }

  return {
    chat,
    messages: messages ?? [],
    before,
    loadOlderMessages,
    isFetchingOlderMessages,
    isChatLoading: isChatLoading || isLoadingMessages,
    isChatError,
    isSaving: createMessageMutation.isPending,
    saveUserMessage,
    reviseUserMessage,
    refreshMessages,
  };
}
