import { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { signInPathFor } from '../../utils/returnPath';

interface AuthGuardProps {
  children: React.ReactNode;
}

export default function AuthGuard({ children }: AuthGuardProps) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isSessionChecked = useAuthStore((state) => state.isSessionChecked);
  const checkSession = useAuthStore((state) => state.checkSession);
  const location = useLocation();

  useEffect(() => {
    // Guards against a stale persisted `isAuthenticated: true` (e.g. the
    // Session cookie expired while the app was closed). Idempotent: the
    // Store dedupes concurrent/repeated calls once a check has run.
    checkSession();
  }, [checkSession]);

  // Until the server confirms a persisted session, show nothing protected:
  // the first render happens before the check starts and must not flash
  // content that may be revoked a moment later.
  if (isAuthenticated && !isSessionChecked) {
    return (
      <div className="h-screen w-full flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-brand-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // Content asks for an account (PD-095): sign in, then back to what was
  // opened.
  if (!isAuthenticated) {
    return <Navigate to={signInPathFor(location)} replace />;
  }

  const profile = useAuthStore.getState().profile;
  const isOnboarded = profile?.user?.settings?.isOnboarded;

  // Every onboarding step saves something, which waits for a verified email:
  // until then the account enters and looks around, under the notice that
  // asks it to verify. Prevent redirect loop if we're already trying to
  // render Onboarding.
  if (
    isAuthenticated &&
    isOnboarded === false &&
    profile?.emailConfirmed !== false &&
    window.location.pathname !== '/onboarding'
  ) {
    return <Navigate to="/onboarding" replace />;
  }

  return <>{children}</>;
}
