import { apiFetch } from "@/lib/api";

const SNAKE_TO_CAMEL = {
  created_at: "createdAt",
  updated_at: "updatedAt",
  pinned_at: "pinnedAt",
  archived_at: "archivedAt",
  file_ids: "fileIds",
  chat_id: "chatId",
  user_id: "userId",
  folder_id: "folderId",
};

function toCamelCase(obj) {
  if (!obj || typeof obj !== "object") {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(toCamelCase);
  }

  const transformed = {};
  for (const [key, value] of Object.entries(obj)) {
    transformed[SNAKE_TO_CAMEL[key] ?? key] = toCamelCase(value);
  }
  return transformed;
}

const chatsFetch = async (endpoint, options) =>
  toCamelCase(await apiFetch(`/api/chats${endpoint}`, options));

export const chatsClient = {
  getIssueSuggestions() {
    return chatsFetch("/suggestions/issues");
  },

  getPersonalSuggestion() {
    return chatsFetch("/suggestions/personal", { method: "POST" });
  },

  async getChats() {
    const data = await chatsFetch("");
    return data.chats;
  },

  async getChat(chatId) {
    return chatsFetch(`/${chatId}`);
  },

  async createChat(id = null, title = null, folderId = null, message, memoryDisabled = false) {
    return chatsFetch("", {
      method: "POST",
      body: JSON.stringify({ id, title, folder_id: folderId, message, memoryDisabled }),
    });
  },

  async updateChat(chatId, updates) {
    return chatsFetch(`/${chatId}`, {
      method: "PATCH",
      body: JSON.stringify(updates),
    });
  },

  async deleteChat(chatId) {
    return chatsFetch(`/${chatId}`, {
      method: "DELETE",
    });
  },

  async getMessages(chatId, { before, signal } = {}) {
    const query = new URLSearchParams({ view: "turns" });
    if (before) query.set("before", before);
    return chatsFetch(`/${chatId}/messages?${query}`, { signal });
  },

  async stopCompletion(chatId, generationId) {
    return chatsFetch(`/${chatId}/completion/${generationId}`, { method: "DELETE" });
  },

  async createMessage(chatId, message) {
    return chatsFetch(`/${chatId}/messages`, {
      method: "POST",
      body: JSON.stringify(message),
    });
  },

  async deleteMessage(chatId, messageId) {
    return chatsFetch(`/${chatId}/messages/${messageId}`, {
      method: "DELETE",
    });
  },

  async reviseMessage(chatId, messageId, revision) {
    return chatsFetch(`/${chatId}/messages/${messageId}?view=turns`, {
      method: "PATCH",
      body: JSON.stringify(revision),
    });
  },

  async pinChat(chatId) {
    return chatsFetch(`/${chatId}/pin`, {
      method: "POST",
    });
  },

  async unpinChat(chatId) {
    return chatsFetch(`/${chatId}/pin`, {
      method: "DELETE",
    });
  },

  async archiveChat(chatId) {
    return chatsFetch(`/${chatId}/archive`, {
      method: "POST",
    });
  },

  async unarchiveChat(chatId) {
    return chatsFetch(`/${chatId}/archive`, {
      method: "DELETE",
    });
  },
};
