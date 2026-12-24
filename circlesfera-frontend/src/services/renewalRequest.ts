import { Capacitor, CapacitorHttp } from '@capacitor/core';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { apiErrorStatus } from '../utils/apiErrorMessage';
import { endRenewal, type RenewalPath, startRenewal } from './sessionFreshness';

// How long an answer is waited for. A renewal of a participant is known by
// its id and can be asked for again at any time. One of staff cannot: its
// token is good once, so it is waited for as long as the server's proxy does.
export const RENEWAL_LIMIT_MS: Record<RenewalPath, number> = {
  '/auth/refresh': 30_000,
  '/admin-auth/refresh': 60_000,
};

type Ask = {
  url: string;
  headers: Record<string, string>;
  limit: number;
  signal: AbortSignal;
};

function askInBrowser({ url, headers, signal }: Ask): Promise<unknown> {
  return axios.post(url, {}, { withCredentials: true, headers, signal });
}

// How long the device waits, so that it ends no later than the app does. iOS
// takes the first figure alone, for the whole request. Android takes the
// first for each address it tries, the old kind and the new, and the second
// for the answer.
function deviceLimits(limit: number) {
  return Capacitor.getPlatform() === 'ios'
    ? { connectTimeout: limit, readTimeout: limit }
    : { connectTimeout: limit / 3, readTimeout: limit / 3 };
}

// In the apps an ordinary request goes on after it is told to end, and its
// answer, however late, would put back the cookies of before. This one is
// ended by the device itself. It fails as the browser's does, for the app to
// tell a lost connection from a refusal.
async function askInApp({ url, headers, limit }: Ask): Promise<void> {
  const response = await CapacitorHttp.request({
    method: 'POST',
    url,
    headers: { 'Content-Type': 'application/json', ...headers },
    data: {},
    ...deviceLimits(limit),
  }).catch((error: unknown) => {
    throw new AxiosError(
      error instanceof Error ? error.message : 'Network Error',
      AxiosError.ERR_NETWORK,
    );
  });
  const { status, data } = response;
  if (status < 200 || status >= 300) {
    throw new AxiosError(
      `Request failed with status code ${status}`,
      status < 500 ? AxiosError.ERR_BAD_REQUEST : AxiosError.ERR_BAD_RESPONSE,
      undefined,
      undefined,
      {
        status,
        data,
        statusText: '',
        headers: {},
        config: { headers: new AxiosHeaders() },
      },
    );
  }
}

// Asks the server to renew the session. With no answer it fails, and the next
// one repeats it with the same id.
export async function sendRenewal(
  apiUrl: string,
  path: RenewalPath,
): Promise<void> {
  const limit = RENEWAL_LIMIT_MS[path];
  const headers: Record<string, string> =
    path === '/auth/refresh' ? { 'x-renewal-id': startRenewal(path) } : {};
  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Whatever the request does, the wait ends here.
  const over = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AxiosError('No answer to the renewal', AxiosError.ETIMEDOUT));
      request.abort();
    }, limit);
  });
  const ask = Capacitor.isNativePlatform() ? askInApp : askInBrowser;
  try {
    await Promise.race([
      ask({ url: `${apiUrl}${path}`, headers, limit, signal: request.signal }),
      over,
    ]);
  } catch (error) {
    // Answered: the session is over, or it went on without this one. With the
    // same id a session someone else goes on with would never be found out.
    const status = apiErrorStatus(error);
    if (status === 401 || status === 409) endRenewal(path);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
