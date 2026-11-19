import { useRef } from "preact/hooks";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-preact";
import { DB_CONSTANTS } from "@faster-chat/shared";
import { adminClient } from "@/lib/adminClient";
import { Button } from "@/components/ui/button";

const dateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
  dateStyle: "short",
  timeStyle: "medium",
});
const numberFormat = new Intl.NumberFormat("en-US");
const dollarFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});
const columns = ["Name", "Last Chat", "LLM Token", "Gen. Images", "Web Search", "Most Use Model"];
const dateInputClass =
  "border-theme-border bg-theme-canvas text-theme-text focus:border-theme-primary rounded-lg border px-3 py-1.5 text-sm";

function defaultRange() {
  const now = Date.now() + 9 * DB_CONSTANTS.MILLISECONDS_PER_HOUR;
  return {
    start: new Date(now - 29 * DB_CONSTANTS.MILLISECONDS_PER_DAY).toISOString().slice(0, 10),
    end: new Date(now).toISOString().slice(0, 10),
  };
}

function formatCost(cost) {
  if (cost == null) return "—";
  if (cost > 0 && cost < 0.000001) return "<$0.000001";
  return dollarFormat.format(cost);
}

function formatCount({ count, hasEstimatedCount }) {
  if (hasEstimatedCount && count === 0) return "—";
  return `${hasEstimatedCount ? "≈" : ""}${numberFormat.format(count)}`;
}

function formatPartialCost(cost, incomplete) {
  if (!incomplete) return formatCost(cost);
  return cost > 0 ? `${formatCost(cost)} (partial)` : "—";
}

function UsageDetails({ user }) {
  const panelRef = useRef(null);
  const hideTimer = useRef(null);
  const panelId = `usage-details-${user.id}`;
  const tools = [
    { label: "Gen. Image", ...user.tools.image },
    { label: "Web Search", ...user.tools.webSearch },
  ];
  const incompleteCost =
    user.models.some((model) => model.estimatedCost == null) ||
    tools.some((tool) => tool.hasUnpricedUsage);
  const totalCost =
    user.models.reduce((sum, model) => sum + (model.estimatedCost ?? 0), 0) +
    tools.reduce((sum, tool) => sum + tool.estimatedCost, 0);

  function showDetails(event) {
    clearTimeout(hideTimer.current);
    const panel = panelRef.current;
    if (panel.matches(":popover-open")) return;
    const anchor = event.currentTarget.getBoundingClientRect();
    panel.showPopover();
    const { offsetWidth, offsetHeight } = panel;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - offsetWidth - 8));
    const top =
      anchor.bottom + offsetHeight + 16 <= window.innerHeight
        ? anchor.bottom + 6
        : Math.max(8, anchor.top - offsetHeight - 6);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  function hideDetails() {
    clearTimeout(hideTimer.current);
    panelRef.current?.hidePopover();
  }

  function scheduleHide(event) {
    if (event.pointerType !== "touch") hideTimer.current = setTimeout(hideDetails, 120);
  }

  return (
    <>
      <button
        type="button"
        aria-label={`Usage breakdown for ${user.username}`}
        aria-controls={panelId}
        onPointerEnter={showDetails}
        onPointerLeave={scheduleHide}
        onFocus={showDetails}
        onBlur={hideDetails}
        onClick={showDetails}
        className="text-theme-text-muted hover:text-theme-text focus-visible:text-theme-text rounded-full p-1">
        <Info size={16} aria-hidden="true" />
      </button>
      <div
        ref={panelRef}
        id={panelId}
        popover="auto"
        onPointerEnter={() => clearTimeout(hideTimer.current)}
        onPointerLeave={scheduleHide}
        className="border-theme-border bg-theme-surface text-theme-text fixed inset-auto m-0 max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-auto rounded-lg border p-3 text-xs shadow-lg">
        <table className="text-left whitespace-nowrap tabular-nums">
          <thead className="border-theme-border text-theme-text-muted border-b">
            <tr>
              <th scope="col" className="pr-3 pb-1">
                Model
              </th>
              <th scope="col" className="pr-3 pb-1 text-right">
                Token In
              </th>
              <th scope="col" className="pr-3 pb-1 text-right">
                Token Out
              </th>
              <th scope="col" className="pb-1 text-right">
                Est. Cost (USD)
              </th>
            </tr>
          </thead>
          <tbody>
            {user.models.map((model) => (
              <tr key={model.model}>
                <th scope="row" className="py-1 pr-3 font-medium">
                  {model.model}
                </th>
                <td className="pr-3 text-right">{numberFormat.format(model.inputTokens)}</td>
                <td className="pr-3 text-right">{numberFormat.format(model.outputTokens)}</td>
                <td className="text-right">{formatCost(model.estimatedCost)}</td>
              </tr>
            ))}
            {tools.map((tool) => (
              <tr key={tool.label}>
                <th scope="row" colSpan={3} className="py-1 pr-3 font-medium">
                  {tool.label}
                </th>
                <td className="text-right">
                  {tool.hasEstimatedCount && !tool.hasUnpricedUsage ? "≈" : ""}
                  {formatPartialCost(tool.estimatedCost, tool.hasUnpricedUsage)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-theme-border border-t font-semibold">
            <tr>
              <th scope="row" colSpan={3} className="pt-1">
                Estimated total
              </th>
              <td className="pt-1 text-right">{formatPartialCost(totalCost, incompleteCost)}</td>
            </tr>
          </tfoot>
        </table>
        {incompleteCost && (
          <p className="text-theme-text-muted mt-2">Some usage has no cost data.</p>
        )}
      </div>
    </>
  );
}

export default function UsageTab() {
  const { usageStart, usageEnd, usagePeriod } = useSearch({ strict: false });
  const navigate = useNavigate();
  const allTime = usagePeriod === "all";
  const range = usageStart && usageEnd ? { start: usageStart, end: usageEnd } : defaultRange();
  const queryRange = allTime ? undefined : range;
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ["admin", "usage", queryRange?.start, queryRange?.end],
    queryFn: () => adminClient.getUsage(queryRange),
    staleTime: 0,
  });
  const users = data?.users ?? [];

  function handleSearch(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const start = form.get("start");
    const end = form.get("end");
    if (start > end) {
      const input = event.currentTarget.elements.end;
      input.setCustomValidity("End date must be on or after the start date.");
      input.reportValidity();
      return;
    }
    if (!allTime && start === range.start && end === range.end) {
      refetch();
      return;
    }
    navigate({
      search: (previous) => ({
        ...previous,
        usageStart: start,
        usageEnd: end,
        usagePeriod: undefined,
      }),
    });
  }

  function handleAllTime() {
    if (allTime) {
      refetch();
      return;
    }
    navigate({ search: (previous) => ({ ...previous, usagePeriod: "all" }) });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-theme-surface flex flex-wrap items-center justify-between gap-4 border-b px-6 py-4">
        <div>
          <h2 className="text-theme-text text-lg font-semibold">Usage</h2>
          {allTime && <p className="text-theme-text-muted mt-1 text-sm">All-time totals</p>}
        </div>
        <form
          key={`${range.start}/${range.end}`}
          onSubmit={handleSearch}
          onInput={(event) => event.currentTarget.elements.end.setCustomValidity("")}
          className="flex flex-wrap items-end gap-2">
          <label className="text-theme-text-muted flex flex-col gap-1 text-xs">
            Start date
            <input
              type="date"
              name="start"
              defaultValue={range.start}
              required
              className={dateInputClass}
            />
          </label>
          <label className="text-theme-text-muted flex flex-col gap-1 text-xs">
            End date
            <input
              type="date"
              name="end"
              defaultValue={range.end}
              required
              className={dateInputClass}
            />
          </label>
          <Button color="theme" type="submit" disabled={isFetching}>
            Search
          </Button>
          <Button
            outline
            type="button"
            onClick={handleAllTime}
            aria-pressed={allTime}
            disabled={isFetching}>
            All time
          </Button>
        </form>
      </div>
      <div className="flex-1 overflow-auto px-6 py-4">
        {error && (
          <div role="alert" className="text-theme-red pb-4">
            Error loading usage: {error.message}
          </div>
        )}
        {isFetching && (
          <div role="status" className="text-theme-text-muted pb-4">
            Loading usage...
          </div>
        )}
        {data?.includesHistoricalUsage && (
          <p className="text-theme-text-muted pb-4 text-sm">
            Historical results include only usage recoverable from saved records. Use All time to
            include web search totals without date information.
          </p>
        )}
        <table className="w-full whitespace-nowrap">
          <thead>
            <tr className="border-theme-surface border-b">
              {columns.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="text-theme-text-muted pr-6 pb-3 text-left text-xs font-semibold tracking-wider uppercase">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {users.map((user) => {
              const top = user.models[0];
              return (
                <tr
                  key={user.id}
                  className="border-theme-surface hover:bg-theme-canvas-alt border-b">
                  <td className="py-4 pr-6">
                    <div className="flex items-center gap-3">
                      <div className="bg-theme-yellow text-theme-canvas flex h-10 w-10 items-center justify-center rounded-full">
                        {user.username.charAt(0).toUpperCase()}
                      </div>
                      <span className="text-theme-text font-medium">{user.username}</span>
                    </div>
                  </td>
                  <td className="text-theme-text-muted py-4 pr-6 tabular-nums">
                    {user.lastChatAt == null ? "—" : dateFormat.format(user.lastChatAt)}
                  </td>
                  <td className="text-theme-text-muted py-4 pr-6 tabular-nums">
                    <div className="flex items-center gap-1">
                      {numberFormat.format(user.totalTokens)}
                      <UsageDetails user={user} />
                    </div>
                  </td>
                  <td className="text-theme-text-muted py-4 pr-6 tabular-nums">
                    {formatCount(user.tools.image)}
                  </td>
                  <td className="text-theme-text-muted py-4 pr-6 tabular-nums">
                    {formatCount(user.tools.webSearch)}
                  </td>
                  <td className="text-theme-text-muted py-4 pr-6">
                    {top
                      ? `${top.model} (${Math.round((top.totalTokens / user.totalTokens) * 100)}%)`
                      : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {data && !users.length && (
          <div className="text-theme-text-muted py-12 text-center">No users found</div>
        )}
      </div>
    </div>
  );
}
