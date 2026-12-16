import { create } from "zustand";
import { persist } from "zustand/middleware";
import defaultTheme from "@/styles/default.json";

// Font presets for chat
export const FONT_PRESETS = [
  {
    id: "system",
    name: "System",
    family:
      'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    preview: "System",
  },
  {
    id: "default",
    name: "Inter",
    family: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    preview: "Inter",
  },
  {
    id: "serif",
    name: "Serif",
    family: 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif',
    preview: "Georgia",
  },
  {
    id: "mono",
    name: "Mono",
    family: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    preview: "JetBrains",
  },
  {
    id: "dyslexic",
    name: "Dyslexic",
    family: '"OpenDyslexic", "Comic Sans MS", cursive, sans-serif',
    preview: "OpenDyslexic",
  },
];

// Font size presets
export const FONT_SIZE_PRESETS = [
  { id: "small", name: "Small", size: "14px" },
  { id: "medium", name: "Medium", size: "16px" },
  { id: "large", name: "Large", size: "18px" },
];

function applyMode(mode) {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.style.colorScheme = mode;
  const colors = defaultTheme.colors[mode];
  for (const [key, value] of Object.entries(colors)) {
    root.style.setProperty(`--theme-${key}`, value);
  }
  root.style.setProperty("--shadow-color", mode === "dark" ? "9 9 11" : "243 244 246");
  root.style.setProperty("--inverted-text", colors.text);
}

// Apply font settings to document root
const applyFontSettings = (fontId, fontSizeId) => {
  const root = document.documentElement;
  const fontPreset = FONT_PRESETS.find((f) => f.id === fontId) || FONT_PRESETS[0];
  const sizePreset = FONT_SIZE_PRESETS.find((s) => s.id === fontSizeId) || FONT_SIZE_PRESETS[0];

  root.style.setProperty("--theme-font-chat", fontPreset.family);
  root.style.setProperty("--theme-font-size-chat", sizePreset.size);
};

export const useThemeStore = create(
  persist(
    (set, get) => ({
      mode: "light",
      // Font settings
      chatFont: "system",
      chatFontSize: "small",
      // Code blocks
      showCodeLineNumbers: false,
      // Assistant message token stats
      showTokenStats: true,

      initializeTheme: () => {
        const { mode, chatFont, chatFontSize } = get();
        applyMode(mode);
        applyFontSettings(chatFont, chatFontSize);
      },

      toggleMode: () => get().setMode(get().mode === "light" ? "dark" : "light"),

      setMode: (mode) => {
        set({ mode });
        applyMode(mode);
      },

      // Set chat font
      setChatFont: (fontId) => {
        const { chatFontSize } = get();
        set({ chatFont: fontId });
        applyFontSettings(fontId, chatFontSize);
      },

      // Set chat font size
      setChatFontSize: (sizeId) => {
        const { chatFont } = get();
        set({ chatFontSize: sizeId });
        applyFontSettings(chatFont, sizeId);
      },

      // Toggle line numbers in code blocks
      setShowCodeLineNumbers: (show) => {
        set({ showCodeLineNumbers: Boolean(show) });
      },

      // Toggle token stats under assistant messages
      setShowTokenStats: (show) => {
        set({ showTokenStats: Boolean(show) });
      },
    }),
    {
      name: "theme-store-v3",
      version: 1,
      migrate: (state) => {
        delete state.themeId;
        return state;
      },
      partialize: (state) => ({
        mode: state.mode,
        chatFont: state.chatFont,
        chatFontSize: state.chatFontSize,
        showCodeLineNumbers: state.showCodeLineNumbers,
        showTokenStats: state.showTokenStats,
      }),
    }
  )
);
