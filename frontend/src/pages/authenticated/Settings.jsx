import { lazy, Suspense } from "preact/compat";
import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/state/useAuthState";
import { useReturnToChat } from "@/hooks/useReturnToChat";
import { FontSelector } from "@/components/settings/FontSelector";
import { ModeSelector } from "@/components/settings/ModeSelector";
import { useThemeStore } from "@/state/useThemeStore";
import { Switch } from "@/components/ui/Switch";
import AccountEmail from "@/components/settings/AccountEmail";
import { apiFetch } from "@/lib/api";
import { KEYBOARD_SHORTCUTS } from "@faster-chat/shared";
import { ArrowLeft, Keyboard } from "lucide-preact";

const MemorySection = lazy(() => import("@/components/settings/MemorySection"));
const tokenFormat = new Intl.NumberFormat("en-US");
const dollarFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function formatEstimatedCost({ estimatedCost, hasUnpricedUsage }) {
  if (estimatedCost == null) return "unavailable";
  const amount =
    estimatedCost > 0 && estimatedCost < 0.01 ? "<$0.01" : dollarFormat.format(estimatedCost);
  return hasUnpricedUsage ? `${amount} (partial)` : amount;
}

const KeyboardShortcut = ({ keys, label }) => (
  <div className="flex items-center justify-between py-2">
    <span className="text-theme-text text-sm">{label}</span>
    <div className="flex items-center gap-1">
      {keys.map((key, i) => (
        <kbd
          key={i}
          className="bg-theme-surface text-theme-text-muted border-theme-surface-strong rounded-md border px-2 py-1 font-mono text-xs font-medium shadow-sm">
          {key}
        </kbd>
      ))}
    </div>
  </div>
);

const Settings = () => {
  const { user } = useAuthState();
  const { data: usage, error: usageError } = useQuery({
    queryKey: ["account-token-usage", user?.id],
    queryFn: () => apiFetch("/api/settings/usage"),
    enabled: user?.id != null,
    staleTime: 0,
  });
  const { returnToChat, isReturning } = useReturnToChat();
  const showCodeLineNumbers = useThemeStore((state) => state.showCodeLineNumbers);
  const setShowCodeLineNumbers = useThemeStore((state) => state.setShowCodeLineNumbers);
  const showTokenStats = useThemeStore((state) => state.showTokenStats);
  const setShowTokenStats = useThemeStore((state) => state.setShowTokenStats);
  const usageItems = usage
    ? [
        ["Total Token Usage", "All time", tokenFormat.format(usage.allTime.totalTokens)],
        ["Total Token Usage", "Last 7 days", tokenFormat.format(usage.lastWeek.totalTokens)],
        ["Most Used Model", "All time", usage.allTime.mostUsedModel ?? "—"],
        ["Most Used Model", "Last 7 days", usage.lastWeek.mostUsedModel ?? "—"],
      ]
    : [];

  return (
    <div className="bg-theme-canvas flex h-full flex-col">
      {/* Header */}
      <div className="border-theme-surface border-b px-6 py-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-theme-text text-2xl font-semibold">Settings</h1>
            <p className="text-theme-text-muted mt-1 text-sm">
              Manage your personal preferences and account settings
            </p>
          </div>
          <button
            type="button"
            onClick={returnToChat}
            disabled={isReturning}
            className="text-theme-text hover:text-theme-text border-theme-surface hover:border-theme-surface-strong hover:bg-theme-surface mt-1 hidden items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-60 md:flex">
            <ArrowLeft size={16} />
            <span>Return to chat</span>
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-2xl space-y-6">
          {/* Account Information */}
          <div className="border-theme-surface bg-theme-canvas-alt rounded-lg border p-6">
            <h2 className="text-theme-text text-lg font-semibold">Account Information</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label className="text-theme-text-muted text-sm font-medium">Username</label>
                <p className="text-theme-text mt-1">{user?.username}</p>
              </div>
              <AccountEmail email={user?.email} />
              <div>
                <label className="text-theme-text-muted text-sm font-medium">Role</label>
                <p className="mt-1">
                  <span
                    className={`inline-flex rounded-md px-2 py-1 text-xs font-medium uppercase ${
                      user?.role === "admin"
                        ? "bg-theme-blue/10 text-theme-blue"
                        : "bg-theme-green/10 text-theme-green"
                    }`}>
                    {user?.role}
                  </span>
                </p>
              </div>
            </div>
            <div className="border-theme-surface-strong mt-5 border-t pt-4">
              <div className="text-theme-text-muted mb-2 flex flex-wrap items-baseline gap-x-2">
                <h3 className="text-sm font-medium">Usage</h3>
                {usage && (
                  <span
                    className="text-xs tabular-nums"
                    title="Estimated OpenAI token, image generation, and web search costs in USD">
                    All-time estimate {formatEstimatedCost(usage.allTime)}
                  </span>
                )}
              </div>
              {usage ? (
                <dl className="border-theme-surface-strong grid grid-cols-2 overflow-hidden rounded-xl border text-center sm:grid-cols-4">
                  {usageItems.map(([label, period, value]) => (
                    <div
                      key={`${label}/${period}`}
                      className="border-theme-surface-strong flex min-w-0 flex-col border-t p-3 even:border-l nth-[-n+2]:border-t-0 sm:border-t-0 sm:not-first:border-l">
                      <dt className="text-theme-text-muted text-xs">
                        {label}
                        <span className="mt-0.5 block">{period}</span>
                      </dt>
                      <dd className="text-theme-text order-first mb-1 text-sm font-semibold wrap-anywhere tabular-nums">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p role="status" className="text-theme-text-muted text-sm">
                  {usageError ? "Token usage is unavailable." : "Loading token usage…"}
                </p>
              )}
            </div>
          </div>

          {/* Appearance */}
          <div className="border-theme-surface bg-theme-canvas-alt rounded-lg border p-6">
            <h2 className="text-theme-text mb-4 text-lg font-semibold">Appearance</h2>
            <ModeSelector />

            <div className="border-theme-surface mt-6 flex items-center justify-between border-t pt-4">
              <div>
                <label className="text-theme-text block text-sm font-medium">
                  Code Line Numbers
                </label>
                <p className="text-theme-text-muted mt-0.5 text-sm">
                  Show line numbers in code blocks
                </p>
              </div>
              <Switch
                value={showCodeLineNumbers}
                onChange={setShowCodeLineNumbers}
                aria-label="Show line numbers in code blocks"
              />
            </div>

            <div className="border-theme-surface mt-4 flex items-center justify-between border-t pt-4">
              <div>
                <label className="text-theme-text block text-sm font-medium">Token Stats</label>
                <p className="text-theme-text-muted mt-0.5 text-sm">
                  Show speed and token counts under assistant replies
                </p>
              </div>
              <Switch
                value={showTokenStats}
                onChange={setShowTokenStats}
                aria-label="Show token stats under assistant replies"
              />
            </div>
          </div>

          {/* Typography */}
          <div className="border-theme-surface bg-theme-canvas-alt rounded-lg border p-6">
            <h2 className="text-theme-text mb-4 text-lg font-semibold">Typography</h2>
            <FontSelector />
          </div>

          {/* Memory */}
          <Suspense fallback={null}>
            <MemorySection />
          </Suspense>

          {/* Keyboard Shortcuts */}
          <div className="border-theme-surface bg-theme-canvas-alt rounded-lg border p-6">
            <div className="mb-4 flex items-center gap-2">
              <Keyboard size={20} className="text-theme-text-muted" />
              <h2 className="text-theme-text text-lg font-semibold">Keyboard Shortcuts</h2>
            </div>
            <div className="divide-theme-surface divide-y">
              {KEYBOARD_SHORTCUTS.map((shortcut) => (
                <KeyboardShortcut key={shortcut.id} keys={shortcut.keys} label={shortcut.label} />
              ))}
            </div>
          </div>

          {/* Notifications (Placeholder) */}
          <div className="border-theme-surface bg-theme-canvas-alt rounded-lg border p-6">
            <h2 className="text-theme-text text-lg font-semibold">Notifications</h2>
            <p className="text-theme-text-muted mt-2 text-sm">
              Notification preferences - Coming soon
            </p>
          </div>

          {/* Privacy (Placeholder) */}
          <div className="border-theme-surface bg-theme-canvas-alt rounded-lg border p-6">
            <h2 className="text-theme-text text-lg font-semibold">Privacy & Security</h2>
            <p className="text-theme-text-muted mt-2 text-sm">
              Security settings and privacy controls - Coming soon
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Settings;
