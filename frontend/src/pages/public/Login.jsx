import { useEffect } from "preact/hooks";
import { Navigate } from "@tanstack/react-router";
import AuthPage from "@/components/auth/AuthPage";
import { useAuthState } from "@/state/useAuthState";

const Login = ({ inviteToken, site }) => {
  const { user, isLoading, checkSession } = useAuthState();

  useEffect(() => {
    if (site) {
      return;
    }
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession, site]);

  if (user && !site) {
    return <Navigate to="/" replace />;
  }

  if (isLoading && !site) {
    return (
      <div className="bg-theme-canvas flex min-h-screen items-center justify-center">
        <div className="text-theme-text-muted">Loading...</div>
      </div>
    );
  }

  return <AuthPage inviteToken={inviteToken} site={site} />;
};

export default Login;
