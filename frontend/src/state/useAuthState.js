import { create } from "zustand";
import { authClient } from "../lib/authClient.js";
import { queryClient } from "../App.jsx";

export const useAuthState = create((set, get) => ({
  user: null,
  isLoading: true,
  error: null,

  setUser: (user) => set({ user, error: null }),
  setError: (error) => set({ error }),
  clearError: () => set({ error: null }),

  checkSession: async (signal) => {
    if (!get().user) set({ isLoading: true, error: null });
    try {
      const data = await authClient.getSession(signal);
      if (signal?.aborted) return;
      const previous = get().user;
      if (previous && previous.id !== data.user?.id) queryClient.clear();
      set({ user: data.user, isLoading: false, error: null });
      return data.session;
    } catch (error) {
      if (!signal?.aborted) set({ isLoading: false, error: error.message });
    }
  },

  login: async (username, password) => {
    set({ isLoading: true, error: null });
    try {
      const data = await authClient.login(username, password);
      set({ user: data.user, isLoading: false });
      return data.user;
    } catch (error) {
      set({ user: null, isLoading: false, error: error.message });
      throw error;
    }
  },

  register: async (username, password, inviteToken, email) => {
    set({ isLoading: true, error: null });
    try {
      const data = await authClient.register(username, password, inviteToken, email);
      set({ user: data.user, isLoading: false });
      return data.user;
    } catch (error) {
      set({ user: null, isLoading: false, error: error.message });
      throw error;
    }
  },

  logout: async () => {
    set({ isLoading: true, error: null });
    try {
      await authClient.logout();
      // Clear all cached data to prevent cache bleed between users
      queryClient.clear();
      set({ user: null, isLoading: false });
    } catch (error) {
      set({ isLoading: false, error: error.message });
      throw error;
    }
  },
}));
