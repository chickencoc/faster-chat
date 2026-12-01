import { describe, test, expect, vi, afterEach } from "vitest";
import { apiFetch, SESSION_UNAUTHORIZED, sessionFetch } from "./api";

function mockFetch(response) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiFetch", () => {
  test("notifies the session guard on unauthorized JSON and streaming requests without looping on the session check", async () => {
    const notify = vi.fn();
    window.addEventListener(SESSION_UNAUTHORIZED, notify);
    try {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
      await expect(apiFetch("/api/settings/usage")).rejects.toMatchObject({ status: 401 });
      expect((await sessionFetch("/api/chats/example/stream")).status).toBe(401);
      await expect(apiFetch("/api/auth/session")).rejects.toMatchObject({ status: 401 });
      expect(notify).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(SESSION_UNAUTHORIZED, notify);
    }
  });
  test("returns parsed JSON on success", async () => {
    mockFetch(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await apiFetch("/api/version")).toEqual({ ok: true });
  });

  test("throws the server's error message on JSON error responses", async () => {
    mockFetch(new Response(JSON.stringify({ error: "Chat not found" }), { status: 404 }));
    await expect(apiFetch("/api/chats/x")).rejects.toMatchObject({
      message: "Chat not found",
      status: 404,
    });
  });

  test("attaches the parsed body to the error", async () => {
    mockFetch(
      new Response(
        JSON.stringify({
          error: "All image generations failed",
          failures: [{ index: 0, error: "Invalid API key" }],
        }),
        { status: 502 }
      )
    );
    await expect(apiFetch("/api/images/generate")).rejects.toMatchObject({
      message: "All image generations failed",
      status: 502,
      body: {
        error: "All image generations failed",
        failures: [{ index: 0, error: "Invalid API key" }],
      },
    });
  });

  test("throws a readable message when the backend is down (non-JSON body)", async () => {
    mockFetch(new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    await expect(apiFetch("/api/version")).rejects.toMatchObject({
      message: "Server unreachable (502)",
      status: 502,
    });
  });

  test("throws a readable message on an empty error body", async () => {
    mockFetch(new Response(null, { status: 503 }));
    await expect(apiFetch("/api/version")).rejects.toMatchObject({
      message: "Server unreachable (503)",
      status: 503,
    });
  });
});
