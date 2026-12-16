import { useThemeStore } from "@/state/useThemeStore";
import { Moon, Sun } from "lucide-preact";

export const ModeSelector = () => {
  const mode = useThemeStore((state) => state.mode);
  const setMode = useThemeStore((state) => state.setMode);
  const modes = [
    { id: "light", icon: Sun, label: "Light" },
    { id: "dark", icon: Moon, label: "Dark" },
  ];

  return (
    <div className="bg-theme-surface border-theme-surface-stronger inline-flex gap-1 rounded-lg border p-1">
      {modes.map(({ id, icon: Icon, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={mode === id}
          onClick={() => setMode(id)}
          className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            mode === id
              ? "bg-theme-primary text-theme-canvas-strong shadow-sm"
              : "text-theme-text-muted hover:text-theme-text hover:bg-theme-surface-strong"
          }`}>
          <Icon size={16} />
          {label}
        </button>
      ))}
    </div>
  );
};
