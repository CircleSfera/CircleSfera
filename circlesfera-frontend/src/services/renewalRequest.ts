import axios, { AxiosError } from 'axios';
import {
  endRenewal,
  isSessionOver,
  type RenewalPath,
  startRenewal,
} from './sessionFreshness';

// How long an answer is waited for. A renewal of a participant is known by
// its id and can be asked for again at any time. One of staff cannot: its
// token is good once, so it is waited for as long as the server's proxy does.
export const RENEWAL_LIMIT_MS: Record<RenewalPath, number> = {
  '/auth/refresh': 30_000,
  '/admin-auth/refresh': 60_000,
};

// Asks the server to renew the session. With no answer it fails, and the next
// one repeats it with the same id.
export async function sendRenewal(
  apiUrl: string,
  path: RenewalPath,
): Promise<void> {
  const headers =
    path === '/auth/refresh' ? { 'x-renewal-id': startRenewal(path) } : {};
  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The apps' own requests take neither a time limit nor an end: the wait
  // ends here whatever they do.
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AxiosError('No answer to the renewal', AxiosError.ETIMEDOUT));
      request.abort();
    }, RENEWAL_LIMIT_MS[path]);
  });
  try {
    await Promise.race([
      axios.post(
        `${apiUrl}${path}`,
        {},
        { withCredentials: true, headers, signal: request.signal },
      ),
      limit,
    ]);
  } catch (error) {
    if (isSessionOver(error)) endRenewal(path);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
