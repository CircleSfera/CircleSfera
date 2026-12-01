import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { RETURN_PARAM, safeReturnPath } from '../../utils/returnPath';

interface GuestGuardProps {
  children: React.ReactNode;
}

export default function GuestGuard({ children }: GuestGuardProps) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [searchParams] = useSearchParams();

  // A signed-in account goes to what it was sent to sign in for, or home.
  if (isAuthenticated) {
    return (
      <Navigate to={safeReturnPath(searchParams.get(RETURN_PARAM))} replace />
    );
  }

  return <>{children}</>;
}
