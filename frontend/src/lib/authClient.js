import { apiFetch } from "@/lib/api";

export const authClient = {
  async register(username, password, inviteToken, email) {
    return apiFetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username, password, inviteToken, email }),
    });
  },

  async updateEmail(email) {
    return apiFetch("/api/auth/email", {
      method: "PUT",
      body: JSON.stringify({ email }),
    });
  },

  async getSetup() {
    return apiFetch("/api/auth/setup");
  },

  async validateInvite(token) {
    try {
      const data = await apiFetch(`/api/auth/invites/${encodeURIComponent(token)}`);
      return Boolean(data.valid);
    } catch {
      return false;
    }
  },

  async login(username, password, site) {
    return apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, site }),
    });
  },

  async logout() {
    return apiFetch("/api/auth/logout", {
      method: "POST",
    });
  },

  async getSession(signal) {
    try {
      return await apiFetch("/api/auth/session", {
        method: "GET",
        signal,
      });
    } catch (error) {
      if (error.status === 401) return { user: null };
      throw error;
    }
  },
};
