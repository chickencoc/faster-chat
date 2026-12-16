import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { useLayoutEffect } from "preact/hooks";
import { router } from "./router";
import { useThemeStore } from "./state/useThemeStore";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 10,
    },
  },
});

const App = () => {
  const initializeTheme = useThemeStore((state) => state.initializeTheme);
  const mode = useThemeStore((state) => state.mode);
  useLayoutEffect(() => {
    initializeTheme();
  }, [initializeTheme]);

  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster
        theme={mode}
        position="bottom-center"
        className="min-[601px]:left-[var(--chat-toast-center,50%)]!"
        offset={{ bottom: "var(--chat-toast-bottom, 24px)" }}
        mobileOffset={{ bottom: "var(--chat-toast-bottom, 16px)" }}
        toastOptions={{
          className: "!bg-theme-surface !text-theme-text !border-theme-border",
        }}
      />
    </QueryClientProvider>
  );
};

export default App;
