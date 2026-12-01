export const API_BASE = import.meta.env.DEV ? "http://localhost:3001" : "";
export const SESSION_UNAUTHORIZED = "session-unauthorized";

export async function sessionFetch(url, options) {
  const response = await fetch(url, options);
  if (response.status === 401 && url !== `${API_BASE}/api/auth/session`) {
    window.dispatchEvent(new Event(SESSION_UNAUTHORIZED));
  }
  return response;
}

export async function apiFetch(endpoint, options = {}) {
  const { headers: optionHeaders, ...restOptions } = options;

  const response = await sessionFetch(`${API_BASE}${endpoint}`, {
    ...restOptions,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...optionHeaders,
    },
  });

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const error = new Error(data?.error || `Server unreachable (${response.status})`);
    error.status = response.status;
    error.body = data;
    throw error;
  }

  return response.json();
}
