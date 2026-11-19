import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import { adminClient } from "@/lib/adminClient";
import UsageTab from "./UsageTab";

vi.mock("@/lib/adminClient", () => ({ adminClient: { getUsage: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => search,
  useNavigate: () => navigate,
}));

const navigate = vi.fn();
let search = {};

beforeEach(() => {
  vi.clearAllMocks();
  search = {};
});

test("loads the last 30 KST dates and applies picker changes only on Search", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-13T15:01:00Z"));
  const queryClient = new QueryClient();
  adminClient.getUsage.mockResolvedValue({ users: [] });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <UsageTab />
    </QueryClientProvider>
  );

  try {
    const start = await screen.findByLabelText("Start date");
    const end = screen.getByLabelText("End date");
    expect(start.value).toBe("2026-10-16");
    expect(end.value).toBe("2026-11-14");
    await screen.findByText("No users found");
    expect(adminClient.getUsage).toHaveBeenCalledWith({ start: "2026-10-16", end: "2026-11-14" });
    fireEvent.input(start, { target: { value: "2026-11-01" } });
    fireEvent.input(end, { target: { value: "2026-11-04" } });
    expect(adminClient.getUsage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(navigate.mock.calls[0][0].search({ tab: "usage" })).toEqual({
      tab: "usage",
      usageStart: "2026-11-01",
      usageEnd: "2026-11-04",
    });
  } finally {
    unmount();
    queryClient.clear();
    clock.mockRestore();
  }
});

test("All time includes undated search totals and Search restores the date filter", async () => {
  const queryClient = new QueryClient();
  adminClient.getUsage.mockImplementation(async (range) => ({
    users: [
      {
        id: 1,
        username: "historical-user",
        lastChatAt: null,
        totalTokens: 0,
        models: [],
        tools: {
          image: { count: 0, estimatedCost: 0 },
          webSearch: { count: range ? 0 : 149, estimatedCost: range ? 0 : 1.49 },
        },
      },
    ],
  }));
  const view = () => (
    <QueryClientProvider client={queryClient}>
      <UsageTab />
    </QueryClientProvider>
  );
  const { unmount, rerender } = render(view());
  try {
    await screen.findByText("historical-user");
    fireEvent.click(screen.getByRole("button", { name: "All time" }));
    search = navigate.mock.lastCall[0].search({ tab: "usage" });
    expect(search.usagePeriod).toBe("all");
    rerender(view());
    await screen.findByText("149");
    expect(adminClient.getUsage).toHaveBeenLastCalledWith(undefined);
    expect(screen.getByRole("button", { name: "All time" }).getAttribute("aria-pressed")).toBe(
      "true"
    );

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    search = navigate.mock.lastCall[0].search(search);
    expect(search.usagePeriod).toBeUndefined();
    rerender(view());
    await waitFor(() =>
      expect(adminClient.getUsage).toHaveBeenLastCalledWith({
        start: search.usageStart,
        end: search.usageEnd,
      })
    );
    expect(screen.queryByText("149")).toBeNull();
  } finally {
    unmount();
    queryClient.clear();
  }
});
