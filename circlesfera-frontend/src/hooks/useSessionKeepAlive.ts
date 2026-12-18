import { useEffect } from 'react';
import { signInAgain } from '../services/api';
import { keepSessionFresh } from '../services/sessionKeepAlive';

// While `active` (a participant signed in, with the session checked), keeps
// the session's access cookie valid; signed out, it renews nothing. A
// session that cannot be renewed signs out and sends to sign in again, as a
// request that finds it expired does.
export function useSessionKeepAlive(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return keepSessionFresh('/auth/refresh', signInAgain);
  }, [active]);
}
