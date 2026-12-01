import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { chatsClient } from "@/lib/chatsClient";
import { useUiState } from "@/state/useUiState";
import { useAuthState } from "@/state/useAuthState";
import { getMessageTimestamp } from "@/lib/messageUtils";
import { toCanonicalMessage } from "@/lib/messageShape.js";
import { sortChatsLikeServer } from "@/lib/chatSort.js";
import { chatKeys, folderKeys } from "./queryKeys";
import { useChatNavigation } from "./useChatNavigation";

// Re-export for backward compatibility
export { chatKeys };

export function useChatsQuery() {
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useQuery({
    queryKey: chatKeys.list(userId),
    queryFn: () => chatsClient.getChats(),
    enabled: userId !== null,
  });
}

export function useChatQuery(chatId) {
  const userId = useAuthState((state) => state.user?.id ?? null);
  const draft = useUiState((state) => state.draftChat);
  const isDraft = draft?.id === chatId && draft?.userId === userId;
  const query = useQuery({
    queryKey: chatKeys.detail(userId, chatId),
    queryFn: () => chatsClient.getChat(chatId),
    enabled: userId !== null && !!chatId && !isDraft,
    staleTime: 0,
    refetchInterval: (entry) => (entry.state.data?.generationId ? 1500 : false),
  });
  return isDraft ? { ...query, data: draft, isLoading: false, isError: false } : query;
}

const emptyPage = { messages: [], nextCursor: null };
const selectMessagePage = (page) => ({ ...page, messages: page.messages.map(toCanonicalMessage) });

export function mergeLatestMessagePage(cached, page) {
  if (!page.nextCursor || !cached) return page;
  const overlap = cached.messages.findIndex((m) => m.id === page.nextCursor);
  if (overlap <= 0) return page;
  return {
    messages: [...cached.messages.slice(0, overlap), ...page.messages],
    nextCursor: cached.nextCursor,
  };
}

export function useMessagesQuery(chatId) {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);
  const draft = useUiState((state) => state.draftChat);
  const isDraft = draft?.id === chatId && draft?.userId === userId;
  const key = chatKeys.messages(userId, chatId);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const page = await chatsClient.getMessages(chatId, { signal });
      return mergeLatestMessagePage(queryClient.getQueryData(key), page);
    },
    select: selectMessagePage,
    enabled: userId !== null && !!chatId && !isDraft,
    staleTime: 0,
    gcTime: 0,
  });
  const older = useMutation({
    gcTime: 0,
    mutationFn: (before) => chatsClient.getMessages(chatId, { before }),
    onMutate: () => queryClient.getQueryCache().find({ queryKey: key, exact: true }),
    onSuccess: (page, before, roomQuery) => {
      if (!roomQuery?.getObserversCount()) return;
      queryClient.setQueryData(key, (current) =>
        current?.nextCursor === before
          ? { messages: [...page.messages, ...current.messages], nextCursor: page.nextCursor }
          : current
      );
    },
  });
  const page = query.data ?? emptyPage;
  return {
    ...query,
    data: page.messages,
    isLoading: !isDraft && query.isLoading,
    isError: !isDraft && query.isError,
    before: page.nextCursor,
    loadOlderMessages: older.mutateAsync,
    isFetchingOlderMessages: older.isPending,
  };
}

export function useCreateChatMutation() {
  const userId = useAuthState((state) => state.user?.id ?? null);
  return useMutation({
    mutationFn: async ({ id, title, folderId } = {}) => ({
      id: id || crypto.randomUUID(),
      title: title || null,
      folderId: folderId || null,
      userId,
      memoryDisabled: false,
    }),
    onSuccess: (draft) => {
      useUiState.getState().setDraftChat(draft);
    },
  });
}

export function useUpdateChatMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useMutation({
    mutationFn: ({ chatId, updates }) => chatsClient.updateChat(chatId, updates),
    onSuccess: (updatedChat, { chatId }) => {
      queryClient.setQueryData(chatKeys.detail(userId, chatId), updatedChat);
      queryClient.setQueryData(chatKeys.list(userId), (old) => {
        if (!old) {
          return old;
        }
        return old.map((chat) => (chat.id === chatId ? updatedChat : chat));
      });
    },
  });
}

export function useDeleteChatMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useMutation({
    mutationFn: (chatId) => chatsClient.deleteChat(chatId),
    onSuccess: (_, chatId) => {
      queryClient.setQueryData(chatKeys.list(userId), (old) => {
        if (!old) {
          return old;
        }
        return old.filter((chat) => chat.id !== chatId);
      });
      queryClient.removeQueries({ queryKey: chatKeys.detail(userId, chatId) });
      queryClient.removeQueries({ queryKey: chatKeys.messages(userId, chatId) });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useCreateMessageMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);
  const { finishDraft } = useChatNavigation();

  return useMutation({
    mutationFn: async ({ chatId, message }) => {
      const draft = useUiState.getState().draftChat;
      if (draft?.id !== chatId || draft.userId !== userId) {
        return chatsClient.createMessage(chatId, message);
      }
      const { firstMessage, ...chat } = await chatsClient.createChat(
        chatId,
        draft.title,
        draft.folderId,
        message,
        draft.memoryDisabled
      );
      queryClient.setQueryData(chatKeys.detail(userId, chatId), chat);
      if (!draft.folderId) {
        queryClient.setQueryData(chatKeys.list(userId), (old) =>
          sortChatsLikeServer([chat, ...(old || [])])
        );
      }
      if (draft.folderId) {
        queryClient.invalidateQueries({ queryKey: folderKeys.chats(userId, draft.folderId) });
      }
      await finishDraft(chatId);
      return firstMessage;
    },

    onMutate: async ({ chatId, message }) => {
      // Cancel outgoing refetches to avoid overwriting optimistic update
      await queryClient.cancelQueries({ queryKey: chatKeys.messages(userId, chatId) });
      await queryClient.cancelQueries({ queryKey: chatKeys.list(userId) });

      // Snapshot previous state for rollback
      const previousChats = queryClient.getQueryData(chatKeys.list(userId));

      // Create optimistic message with stable id/createdAt
      const optimisticId = message.id || `temp-${crypto.randomUUID()}`;
      const optimisticCreatedAt = getMessageTimestamp(message);
      const optimisticMessage = toCanonicalMessage({
        id: optimisticId,
        role: message.role,
        content: message.content,
        fileIds: message.fileIds || [],
        model: message.model || null,
        createdAt: optimisticCreatedAt,
        metadata: message.metadata,
      });

      if (message.role === "user") {
        // Insert optimistic message into cache
        queryClient.setQueryData(chatKeys.messages(userId, chatId), (old = emptyPage) => ({
          ...old,
          messages: [...old.messages, optimisticMessage],
        }));
      }

      // Bump chat to top of list with updated timestamp
      queryClient.setQueryData(chatKeys.list(userId), (old) => {
        if (!old) {
          return old;
        }
        const now = Date.now();
        const updated = old.map((chat) =>
          chat.id === chatId ? { ...chat, updatedAt: now } : chat
        );
        return sortChatsLikeServer(updated);
      });

      return { previousChats, optimisticMessage };
    },

    onSuccess: (savedMessage, { chatId }, context) => {
      const canonical = toCanonicalMessage(savedMessage);
      // Replace optimistic message with saved one from server (by id)
      queryClient.setQueryData(chatKeys.messages(userId, chatId), (old = emptyPage) => {
        let found = false;
        const mapped = old.messages.map((msg) => {
          if (msg.id === canonical.id || msg.id === context?.optimisticMessage?.id) {
            found = true;
            return canonical;
          }
          return msg;
        });
        return { ...old, messages: found ? mapped : [...mapped, canonical] };
      });
    },

    onError: (_error, { chatId }, context) => {
      // Roll back to previous state
      queryClient.setQueryData(chatKeys.messages(userId, chatId), (old = emptyPage) => ({
        ...old,
        messages: old.messages.filter((msg) => msg.id !== context?.optimisticMessage?.id),
      }));
      if (context?.previousChats) {
        queryClient.setQueryData(chatKeys.list(userId), context.previousChats);
      }
    },

    onSettled: (_data, _error, { chatId }) => {
      // Refetch to ensure consistency with server
      queryClient.invalidateQueries({ queryKey: chatKeys.messages(userId, chatId) });
      queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
    },
  });
}

export function usePinChatMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useMutation({
    mutationFn: (chatId) => chatsClient.pinChat(chatId),
    onMutate: async (chatId) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.list(userId) });
      const previousChats = queryClient.getQueryData(chatKeys.list(userId));

      queryClient.setQueryData(chatKeys.list(userId), (old) => {
        if (!old) {
          return old;
        }
        return old.map((chat) => (chat.id === chatId ? { ...chat, pinnedAt: Date.now() } : chat));
      });

      return { previousChats };
    },
    onError: (_, __, context) => {
      if (context?.previousChats) {
        queryClient.setQueryData(chatKeys.list(userId), context.previousChats);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
    },
  });
}

export function useUnpinChatMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useMutation({
    mutationFn: (chatId) => chatsClient.unpinChat(chatId),
    onMutate: async (chatId) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.list(userId) });
      const previousChats = queryClient.getQueryData(chatKeys.list(userId));

      queryClient.setQueryData(chatKeys.list(userId), (old) => {
        if (!old) {
          return old;
        }
        return old.map((chat) => (chat.id === chatId ? { ...chat, pinnedAt: null } : chat));
      });

      return { previousChats };
    },
    onError: (_, __, context) => {
      if (context?.previousChats) {
        queryClient.setQueryData(chatKeys.list(userId), context.previousChats);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
    },
  });
}

export function useArchiveChatMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useMutation({
    mutationFn: (chatId) => chatsClient.archiveChat(chatId),
    onMutate: async (chatId) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.list(userId) });
      const previousChats = queryClient.getQueryData(chatKeys.list(userId));

      // Remove from list (archived chats are filtered out)
      queryClient.setQueryData(chatKeys.list(userId), (old) => {
        if (!old) {
          return old;
        }
        return old.filter((chat) => chat.id !== chatId);
      });

      return { previousChats };
    },
    onError: (_, __, context) => {
      if (context?.previousChats) {
        queryClient.setQueryData(chatKeys.list(userId), context.previousChats);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
    },
  });
}

export function useUnarchiveChatMutation() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);

  return useMutation({
    mutationFn: (chatId) => chatsClient.unarchiveChat(chatId),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.list(userId) });
    },
  });
}
