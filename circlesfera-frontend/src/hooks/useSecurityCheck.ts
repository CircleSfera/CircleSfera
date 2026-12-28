import { useCallback, useState } from 'react';

/**
 * The security check of a form. Its answer is good for one request: once
 * sent it is spent, whatever the server says, and `renew` draws the check
 * again for the next try. Give `round` to the check as its key.
 */
export function useSecurityCheck() {
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  const onToken = useCallback((next: string | null) => {
    setToken(next);
  }, []);

  const renew = useCallback(() => {
    setToken(null);
    setRound((current) => current + 1);
  }, []);

  return { token, round, onToken, renew };
}
