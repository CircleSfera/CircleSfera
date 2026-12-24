import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import {
  RETURN_PARAM,
  safeReturnPath,
  withReturnPath,
} from '../../utils/returnPath';

/**
 * The old address of the Waitlist, which is on the front page. The place to
 * return to is kept: someone signed in goes to it, and the front page hands
 * it to the sign-in for whoever is not.
 */
export default function WaitlistRedirect() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [searchParams] = useSearchParams();
  const next = searchParams.get(RETURN_PARAM);
  return (
    <Navigate
      to={isAuthenticated ? safeReturnPath(next) : withReturnPath('/', next)}
      replace
    />
  );
}
