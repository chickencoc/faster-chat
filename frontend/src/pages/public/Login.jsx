import { useEffect } from "preact/hooks";
import { Navigate } from "@tanstack/react-router";
import AuthPage from "@/components/auth/AuthPage";
import { useAuthState } from "@/state/useAuthState";

const Login = ({ inviteToken }) => {
  const { user, isLoading, checkSession } = useAuthState();

  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession]);

  if (user) {
    return <Navigate to="/" replace />;
  }

  if (isLoading) {
    return (
      <div className="bg-theme-canvas flex min-h-screen items-center justify-center">
        <div className="text-theme-text-muted">Loading...</div>
      </div>
    );
  }

  return <AuthPage inviteToken={inviteToken} />;
};

export default Login;
