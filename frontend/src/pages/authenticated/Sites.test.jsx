import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import Sites from "./Sites";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ apiFetch: (...args) => api(...args) }));
vi.mock("@/state/useAuthState", () => ({
  useAuthState: (select) => select({ user: { id: 19 } }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

describe("Sites", () => {
  test("shows counts and a new-tab link, confirms publishing, revokes and deletes", async () => {
    let site = {
      id: 2,
      filename: "sample.html",
      slug: "sample",
      path: "/_/sites/aB12cD3/sample",
      isPublic: false,
      uniqueVisitors: 3,
      totalVisits: 6,
    };
    api.mockImplementation(async (url, options) => {
      if (url === "/api/sites") {
        return { sites: site ? [site] : [] };
      }
      if (url === "/api/sites/2") {
        site = options.method === "DELETE" ? null : { ...site, ...JSON.parse(options.body) };
        return { success: true };
      }
      throw new Error("Unexpected URL");
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Sites />
      </QueryClientProvider>
    );
    const row = await screen.findByRole("article");
    const link = within(row).getByRole("link", { name: "브라우저에서 열기" });
    expect(link.getAttribute("href")).toBe("/_/sites/aB12cD3/sample");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(within(row).getByText("순 방문 수").nextElementSibling.textContent).toBe("3");
    expect(within(row).getByText("개별 방문 수").nextElementSibling.textContent).toBe("6");
    const toggle = within(row).getByRole("switch");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "공개" }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(within(row).getByRole("button", { name: "사이트 삭제" }));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
    expect(api).toHaveBeenCalledWith("/api/sites/2", { method: "DELETE" });
  });
});
