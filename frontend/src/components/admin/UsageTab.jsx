import { useRef } from "preact/hooks";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-preact";
import { adminClient } from "@/lib/adminClient";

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
const columns = ["Name", "Last Chat", "Total Token", "Most Use Model"];

function formatCost(cost) {
  if (cost == null) return "—";
  if (cost > 0 && cost < 0.000001) return "<$0.000001";
  return dollarFormat.format(cost);
}

function UsageDetails({ user }) {
  const panelRef = useRef(null);
  const hideTimer = useRef(null);
  const panelId = `usage-details-${user.id}`;
  const totalCost = user.models.some((model) => model.estimatedCost == null)
    ? null
    : user.models.reduce((sum, model) => sum + model.estimatedCost, 0);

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
        aria-label={`Token breakdown for ${user.username}`}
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
        {user.models.length ? (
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
            </tbody>
            <tfoot className="border-theme-border border-t font-semibold">
              <tr>
                <th scope="row" colSpan={3} className="pt-1">
                  Estimated total
                </th>
                <td className="pt-1 text-right">{formatCost(totalCost)}</td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <span>No OpenAI token usage recorded</span>
        )}
      </div>
    </>
  );
}

export default function UsageTab() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "usage"],
    queryFn: adminClient.getUsage,
    staleTime: 0,
  });
  const users = data?.users ?? [];

  if (isLoading || error) {
    return (
      <div className="flex h-full items-center justify-center">
        {error ? (
          <div className="text-theme-red">Error loading usage: {error.message}</div>
        ) : (
          <div className="text-theme-text-muted">Loading usage...</div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-theme-surface flex items-center justify-between border-b px-6 py-4">
        <h2 className="text-theme-text text-lg font-semibold">OpenAI Usage</h2>
      </div>
      <div className="flex-1 overflow-auto px-6 py-4">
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
        {!users.length && (
          <div className="text-theme-text-muted py-12 text-center">No users found</div>
        )}
      </div>
    </div>
  );
}
