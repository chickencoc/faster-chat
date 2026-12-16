import MainLayout from "@/components/layout/MainLayout";
import { useAuthState } from "@/state/useAuthState";
import { SESSION_UNAUTHORIZED } from "@/lib/api";
import { IndexRouteGuard } from "@/components/layout/IndexRouteGuard";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useLocation,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "preact/compat";

// Lazy load page components
const Login = lazy(() => import("@/pages/public/Login"));
const Chat = lazy(() => import("@/pages/authenticated/Chat"));
const Admin = lazy(() => import("@/pages/authenticated/Admin"));
const Settings = lazy(() => import("@/pages/authenticated/Settings"));
const Import = lazy(() => import("@/pages/authenticated/Import"));
const Folder = lazy(() => import("@/pages/authenticated/Folder"));
const Gallery = lazy(() => import("@/pages/authenticated/Gallery"));
const Sites = lazy(() => import("@/pages/authenticated/Sites"));

// Loading component
const LoadingSpinner = () => {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="text-theme-text-muted">Loading...</div>
    </div>
  );
};

// Protected Layout Component - handles auth checks and sidebar layout
const ProtectedLayout = () => {
  const { user, isLoading, checkSession } = useAuthState();
  const pathname = useLocation({ select: (location) => location.pathname });

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let checking = false;
    let unauthorizedDuringCheck = false;
    async function check() {
      if (checking) return;
      checking = true;
      clearTimeout(timer);
      const session = await checkSession(controller.signal);
      checking = false;
      if (!controller.signal.aborted && useAuthState.getState().user) {
        timer = setTimeout(check, unauthorizedDuringCheck ? 0 : session?.validForMs ?? 30_000);
        unauthorizedDuringCheck = false;
      }
    }
    function onUnauthorized() {
      if (checking) unauthorizedDuringCheck = true;
      else void check();
    }
    function onVisible() {
      if (document.visibilityState === "visible") void check();
    }
    void check();
    window.addEventListener(SESSION_UNAUTHORIZED, onUnauthorized);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener(SESSION_UNAUTHORIZED, onUnauthorized);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [checkSession, pathname]);

  if (isLoading) {
    return <LoadingSpinner />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return (
    <MainLayout pathname={pathname}>
      <Suspense fallback={<LoadingSpinner />}>
        <Outlet />
      </Suspense>
    </MainLayout>
  );
};

// Root Route
const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

// Public Routes
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: () => (
    <Suspense fallback={<LoadingSpinner />}>
      <Login />
    </Suspense>
  ),
});

const siteLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login/sites",
  component: () => {
    const search = useLocation({ select: (location) => location.searchStr });
    const site = new URLSearchParams(search).get("s");
    if (!site || !/^[a-zA-Z0-9]{7}$/.test(site)) {
      return <div className="text-theme-text p-6">Site not found</div>;
    }
    return (
      <Suspense fallback={<LoadingSpinner />}>
        <Login site={site} />
      </Suspense>
    );
  },
});

const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  component: () => {
    const { token } = inviteRoute.useParams();
    return (
      <Suspense fallback={<LoadingSpinner />}>
        <Login inviteToken={token} />
      </Suspense>
    );
  },
});

// Protected Routes Parent
const protectedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "protected",
  component: ProtectedLayout,
});

// Protected child routes
const indexRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/",
  component: IndexRouteGuard,
});

const chatRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/chat/$chatId",
  component: () => {
    const { chatId } = chatRoute.useParams();
    return <Chat chatId={chatId} />;
  },
});

const adminRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/admin",
  validateSearch: (search) => ({
    tab:
      search?.tab === "users" ||
      search?.tab === "usage" ||
      search?.tab === "models" ||
      search?.tab === "connections" ||
      search?.tab === "customize"
        ? search.tab
        : undefined,
    usageStart: typeof search?.usageStart === "string" ? search.usageStart : undefined,
    usageEnd: typeof search?.usageEnd === "string" ? search.usageEnd : undefined,
    usagePeriod: search?.usagePeriod === "all" ? "all" : undefined,
  }),
  component: () => (
    <Suspense fallback={<LoadingSpinner />}>
      <Admin />
    </Suspense>
  ),
});

const settingsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings",
  component: () => (
    <Suspense fallback={<LoadingSpinner />}>
      <Settings />
    </Suspense>
  ),
});

const importRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/import",
  component: () => (
    <Suspense fallback={<LoadingSpinner />}>
      <Import />
    </Suspense>
  ),
});

const folderRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/folder/$folderId",
  component: () => {
    const { folderId } = folderRoute.useParams();
    return (
      <Suspense fallback={<LoadingSpinner />}>
        <Folder folderId={folderId} />
      </Suspense>
    );
  },
});

const galleryRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/gallery",
  component: () => (
    <Suspense fallback={<LoadingSpinner />}>
      <Gallery />
    </Suspense>
  ),
});

const sitesRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/sites",
  component: Sites,
});

// Route Tree
const routeTree = rootRoute.addChildren([
  loginRoute,
  siteLoginRoute,
  inviteRoute,
  protectedRoute.addChildren([
    indexRoute,
    chatRoute,
    adminRoute,
    settingsRoute,
    importRoute,
    folderRoute,
    galleryRoute,
    sitesRoute,
  ]),
]);

// Create Router
export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});
