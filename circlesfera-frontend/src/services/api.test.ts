import axios, {
  AxiosError,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTabLeftBehind } from '../utils/sharedSession';

const adminPanel = vi.hoisted(() => ({ value: false }));
vi.mock('../utils/adminPanel', () => ({
  // The client asks whether it is on a staff site: the Admin Panel or the
  // Backoffice.
  isStaffHost: () => adminPanel.value,
}));
const notifyActionLimit = vi.hoisted(() => vi.fn());
vi.mock('../utils/actionLimit', () => ({ notifyActionLimit }));
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { apiClient, changeSession, isRenewing, renewSession } from './api';
import { passkeyApi } from './passkey.service';
import { forgetSessionRenewals, msUntilRenewalDue } from './sessionFreshness';

type Reply = { status: number; data?: unknown } | 'network';

// Answers the client's own requests in order, recording what was sent.
function serve(replies: Reply[]) {
  const sent: InternalAxiosRequestConfig[] = [];
  apiClient.defaults.adapter = async (config) => {
    sent.push(config);
    const reply = replies.shift() ?? { status: 200, data: {} };
    if (reply === 'network') {
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    }
    const response = {
      data: reply.data ?? {},
      status: reply.status,
      statusText: '',
      headers: {},
      config,
    } as AxiosResponse;
    if (reply.status >= 400) {
      throw new AxiosError(
        'Request failed',
        String(reply.status),
        config,
        undefined,
        response,
      );
    }
    return response;
  };
  return sent;
}

const csrf = (token: string) =>
  vi.spyOn(axios, 'get').mockResolvedValue({ data: { csrfToken: token } });

const elsewhere = { signedIn: true, username: 'dos', before: 'uno' };

const originalLocation = window.location;
const location = {
  origin: 'https://circlesfera.com',
  pathname: '/',
  search: '',
  hash: '',
  href: '/',
};

describe('apiClient', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    notifyActionLimit.mockReset();
    adminPanel.value = false;
    location.pathname = '/';
    location.search = '';
    location.hash = '';
    location.href = '/';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: location,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('writes nothing from a tab left behind by another one, but a sign-out and the end of its live', async () => {
    csrf('t-0');
    const sent = serve([]);
    useTabLeftBehind.setState({ now: elsewhere });
    await expect(apiClient.post('/posts', {})).rejects.toThrow();
    await apiClient.get('/feed');
    await apiClient.post('/live/end', { streamId: 's1' });
    await apiClient.post('/auth/logout', {});
    expect(sent.map((one) => one.url)).toEqual([
      '/feed',
      '/live/end',
      '/auth/logout',
    ]);
    useTabLeftBehind.setState({ now: null });
  });

  it('writes nothing when the tab is left behind while the token is on its way', async () => {
    // A sign-in response clears any token left by an earlier test.
    serve([]);
    csrf('t-0');
    await apiClient.post('/auth/login', {});
    let answer: (value: unknown) => void = () => {};
    const get = vi.spyOn(axios, 'get').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const sent = serve([]);
    const writing = apiClient.post('/posts', {});
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    useTabLeftBehind.setState({ now: elsewhere });
    answer({ data: { csrfToken: 't-1' } });
    await expect(writing).rejects.toThrow();
    expect(sent).toEqual([]);
    useTabLeftBehind.setState({ now: null });
  });

  it('sends a CSRF token only on writes, fetching it once for concurrent writes', async () => {
    const get = csrf('t-1');
    // A sign-in response clears any token left by an earlier test.
    serve([{ status: 200 }]);
    await apiClient.post('/auth/login', {});
    get.mockClear();
    const sent = serve([{ status: 200 }, { status: 200 }, { status: 200 }]);

    await apiClient.get('/feed');
    await Promise.all([apiClient.post('/a', {}), apiClient.put('/b', {})]);

    expect(sent[0].headers['x-csrf-token']).toBeUndefined();
    expect(sent[1].headers['x-csrf-token']).toBe('t-1');
    expect(sent[2].headers['x-csrf-token']).toBe('t-1');
    expect(get).toHaveBeenCalledTimes(1);
    // On a connection that is dead, it is not waited for without end.
    expect(get.mock.calls[0][1]?.timeout).toBeGreaterThan(0);
  });

  it('drops the CSRF token after signing in, so the next write gets a fresh one', async () => {
    const get = csrf('t-old');
    serve([{ status: 200 }, { status: 200 }]);
    await apiClient.post('/posts', {});
    await apiClient.post('/auth/login', {});
    get.mockResolvedValue({ data: { csrfToken: 't-new' } });
    const sent = serve([{ status: 200 }]);

    await apiClient.post('/posts', {});

    expect(sent[0].headers['x-csrf-token']).toBe('t-new');
  });

  it('retries a write whose CSRF token was refused once with a new token', async () => {
    csrf('t-2');
    const sent = serve([
      { status: 403, data: { message: 'Invalid CSRF Token' } },
      { status: 200, data: { ok: true } },
    ]);

    const res = await apiClient.post('/comments', {});

    expect(res.data).toEqual({ ok: true });
    expect(sent).toHaveLength(2);
    expect(sent[1].headers['x-csrf-token']).toBe('t-2');
  });

  it('gives up after the CSRF retry, or when no new token can be fetched', async () => {
    csrf('t-3');
    serve([
      { status: 403, data: { message: 'Invalid CSRF Token' } },
      {
        status: 403,
        data: { message: 'Invalid CSRF Token', errorCode: 'FORBIDDEN_ACCESS' },
      },
    ]);
    await expect(apiClient.post('/x', {})).rejects.toMatchObject({
      status: 403,
      data: { errorCode: 'FORBIDDEN_ACCESS' },
    });

    vi.spyOn(axios, 'get').mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent = serve([
      { status: 403, data: { message: 'Invalid CSRF Token' } },
    ]);
    await expect(apiClient.post('/login-required', {})).rejects.toMatchObject({
      status: 403,
    });
    expect(sent).toHaveLength(1);
  });

  it('never sends again a write refused for any other reason', async () => {
    csrf('t-6');
    const sent = serve([
      { status: 403, data: { message: 'TEST_ACCOUNT_NO_REAL_MONEY' } },
    ]);

    await expect(
      apiClient.post('/payments/checkout', {}),
    ).rejects.toMatchObject({
      status: 403,
      data: { message: 'TEST_ACCOUNT_NO_REAL_MONEY' },
    });
    expect(sent).toHaveLength(1);
  });

  it('renews an expired session once and repeats the request', async () => {
    csrf('t-4');
    const post = vi.spyOn(axios, 'post').mockResolvedValue({});
    const sent = serve([{ status: 401 }, { status: 200, data: { me: 1 } }]);

    const res = await apiClient.get('/profiles/me');

    expect(post).toHaveBeenCalledWith(
      expect.stringMatching(/\/auth\/refresh$/),
      {},
      expect.objectContaining({ withCredentials: true }),
    );
    expect(res.data).toEqual({ me: 1 });
    expect(sent).toHaveLength(2);
  });

  // A renewal replaces the refresh cookie, and the server ends every session
  // of the sign-in when the old one comes back a second time.
  it('renews once for requests whose session expired together', async () => {
    csrf('t-4b');
    const post = vi
      .spyOn(axios, 'post')
      .mockImplementation(() => new Promise((done) => setTimeout(done, 5)));
    serve([
      { status: 401 },
      { status: 401 },
      { status: 401 },
      { status: 200, data: { n: 1 } },
      { status: 200, data: { n: 2 } },
      { status: 200, data: { n: 3 } },
    ]);

    const answers = await Promise.all([
      apiClient.get('/profiles/me'),
      apiClient.get('/notifications'),
      apiClient.get('/feed'),
    ]);

    expect(post).toHaveBeenCalledTimes(1);
    expect(answers.map((a) => a.data.n).sort()).toEqual([1, 2, 3]);
  });

  it('shares one renewal with the live connection, and renews again later', async () => {
    let finish: () => void = () => {};
    const post = vi.spyOn(axios, 'post').mockImplementation(
      () =>
        new Promise((done) => {
          finish = () => done({});
        }),
    );

    const first = renewSession('/auth/refresh');
    const second = renewSession('/auth/refresh');
    finish();
    await Promise.all([first, second]);
    expect(post).toHaveBeenCalledTimes(1);

    const later = renewSession('/auth/refresh');
    finish();
    await later;
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('records each renewal and each sign-in, so the session is kept fresh from then on', async () => {
    forgetSessionRenewals();
    let finish: () => void = () => {};
    vi.spyOn(axios, 'post').mockImplementation(
      () =>
        new Promise((done) => {
          finish = () => done({});
        }),
    );

    const renewal = renewSession('/auth/refresh');
    expect(isRenewing('/auth/refresh')).toBe(true);
    expect(msUntilRenewalDue('/auth/refresh')).toBe(0);
    finish();
    await renewal;
    expect(isRenewing('/auth/refresh')).toBe(false);
    expect(msUntilRenewalDue('/auth/refresh')).toBeGreaterThan(11 * 60_000);

    forgetSessionRenewals();
    csrf('t-4c');
    serve([{ status: 200 }, { status: 200 }]);
    await apiClient.post('/auth/login', {});
    expect(msUntilRenewalDue('/auth/refresh')).toBeGreaterThan(11 * 60_000);
    expect(msUntilRenewalDue('/admin-auth/refresh')).toBe(0);
    await apiClient.post('/admin-auth/mfa/verify', {});
    expect(msUntilRenewalDue('/admin-auth/refresh')).toBeGreaterThan(
      6 * 60_000,
    );
    forgetSessionRenewals();
  });

  it('renews inside a lock other tabs wait on, when the browser has one', async () => {
    const request = vi.fn((_name: string, run: () => Promise<void>) => run());
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request },
    });
    vi.spyOn(axios, 'post').mockResolvedValue({});

    await renewSession('/admin-auth/refresh');

    expect(request).toHaveBeenCalledWith(
      'circlesfera:renew/admin-auth/refresh',
      expect.any(Function),
    );
    Reflect.deleteProperty(navigator, 'locks');
  });

  it('a renewal ahead of time checks again once its turn comes, inside the lock', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({});
    let wanted = true;
    let turn = () => {};
    const request = vi.fn(
      (_name: string, run: () => Promise<void>) =>
        new Promise<void>((done) => {
          turn = () => void run().then(done);
        }),
    );
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request },
    });

    const renewal = renewSession('/auth/refresh', { onlyIf: () => wanted });
    // While it waited for its turn, it stopped being wanted.
    wanted = false;
    turn();
    await renewal;
    expect(post).not.toHaveBeenCalled();

    const wantedRenewal = renewSession('/auth/refresh', { onlyIf: () => true });
    turn();
    await wantedRenewal;
    expect(post).toHaveBeenCalledTimes(1);

    // A refused request renews with no check.
    const forced = renewSession('/auth/refresh');
    turn();
    await forced;
    expect(post).toHaveBeenCalledTimes(2);

    // A refused request that joins a renewal ahead of time while it waits
    // gets a real renewal, even if its first caller no longer wants one.
    wanted = true;
    const ahead = renewSession('/auth/refresh', { onlyIf: () => wanted });
    const joined = renewSession('/auth/refresh');
    expect(joined).toBe(ahead);
    wanted = false;
    turn();
    await joined;
    expect(post).toHaveBeenCalledTimes(3);
    Reflect.deleteProperty(navigator, 'locks');
    forgetSessionRenewals();
  });

  it('a renewal ahead of time that does nothing is not handed to a later caller', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({});
    let turn = () => {};
    const request = vi.fn(
      (_name: string, run: () => Promise<void>) =>
        new Promise<void>((done) => {
          turn = () => void run().then(done);
        }),
    );
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request },
    });

    const skipped = renewSession('/auth/refresh', { onlyIf: () => false });
    turn();
    // Its place is free the moment it decides to do nothing.
    expect(isRenewing('/auth/refresh')).toBe(false);
    await skipped;
    expect(post).not.toHaveBeenCalled();

    const next = renewSession('/auth/refresh');
    expect(next).not.toBe(skipped);
    turn();
    await next;
    expect(post).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(navigator, 'locks');
    forgetSessionRenewals();
  });

  describe('a change of what the session is', () => {
    const change = () =>
      changeSession('/auth/refresh', (config) =>
        apiClient.post('/profiles/switch/p2', undefined, config),
      );

    beforeEach(() => {
      forgetSessionRenewals();
      csrf('t-switch');
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'locks');
      forgetSessionRenewals();
    });

    it('takes the turn of the renewals, and leaves the session fresh', async () => {
      const request = vi.fn((_name: string, run: () => Promise<unknown>) =>
        run(),
      );
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request },
      });
      serve([{ status: 201 }]);

      await change();

      expect(request).toHaveBeenCalledExactlyOnceWith(
        'circlesfera:renew/auth/refresh',
        expect.any(Function),
      );
      expect(msUntilRenewalDue('/auth/refresh')).toBeGreaterThan(11 * 60_000);
    });

    it('waits for the renewal of its own tab without locks', async () => {
      let renewed = () => {};
      vi.spyOn(axios, 'post').mockReturnValue(
        new Promise((done) => {
          renewed = () => done({});
        }),
      );
      const sent = serve([{ status: 201 }]);

      const renewal = renewSession('/auth/refresh');
      const changing = change();
      await new Promise((done) => setTimeout(done, 5));
      expect(sent).toHaveLength(0);
      renewed();
      await renewal;
      await changing;
      expect(sent).toHaveLength(1);
    });

    it('holds back the renewals of its own tab without locks', async () => {
      const post = vi.spyOn(axios, 'post').mockResolvedValue({});
      let answer = () => {};
      const changing = changeSession(
        '/auth/refresh',
        () =>
          new Promise<void>((done) => {
            answer = done;
          }),
      );
      await Promise.resolve();
      const renewal = renewSession('/auth/refresh');
      await new Promise((done) => setTimeout(done, 5));
      expect(post).not.toHaveBeenCalled();
      answer();
      await changing;
      await renewal;
      expect(post).toHaveBeenCalledOnce();
      // The next one waits for nothing.
      await renewSession('/auth/refresh');
      expect(post).toHaveBeenCalledTimes(2);
    });

    it('makes one change at a time without locks, and holds renewals for all', async () => {
      const post = vi.spyOn(axios, 'post').mockResolvedValue({});
      const answers: (() => void)[] = [];
      const send = vi.fn(() => new Promise<void>((done) => answers.push(done)));
      const wait = () => new Promise((done) => setTimeout(done, 5));
      const one = changeSession('/auth/refresh', send);
      const two = changeSession('/auth/refresh', send);
      await wait();
      expect(send).toHaveBeenCalledOnce();
      answers[0]();
      await one;
      await wait();
      expect(send).toHaveBeenCalledTimes(2);

      const renewal = renewSession('/auth/refresh');
      await wait();
      expect(post).not.toHaveBeenCalled();
      answers[1]();
      await two;
      await renewal;
      expect(post).toHaveBeenCalledOnce();
    });

    // Locks as the browser has them: one at a time, in order. The renewal
    // would wait for ever for a turn the change itself held.
    it('renews the session when asked to, outside its own turn, and is sent once more', async () => {
      let last: Promise<unknown> = Promise.resolve();
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {
          request: (_name: string, run: () => Promise<unknown>) => {
            const mine = last.then(run);
            last = mine.catch(() => {});
            return mine;
          },
        },
      });
      const post = vi.spyOn(axios, 'post').mockResolvedValue({});
      const sent = serve([{ status: 401 }, { status: 201 }]);

      await expect(change()).resolves.toMatchObject({ status: 201 });
      expect(post).toHaveBeenCalledOnce();
      expect(sent).toHaveLength(2);
    });

    it('asks to sign in again when the session is over', async () => {
      vi.spyOn(axios, 'post').mockRejectedValue({ response: { status: 401 } });
      serve([{ status: 401 }]);

      await expect(change()).rejects.toBeTruthy();
      expect(location.href).toContain('/accounts/login');
    });

    it('says any other refusal, and signs no one out for a lost connection', async () => {
      const post = vi.spyOn(axios, 'post').mockRejectedValue('network');
      serve([{ status: 403 }]);
      await expect(change()).rejects.toBeTruthy();
      expect(post).not.toHaveBeenCalled();

      serve([{ status: 401 }]);
      await expect(change()).rejects.toBeTruthy();
      expect(post).toHaveBeenCalledOnce();
      expect(location.href).toBe('/');
    });
  });

  it('never tries to renew the session for sign-in itself', async () => {
    csrf('t-5');
    const post = vi.spyOn(axios, 'post');
    serve([{ status: 401, data: { errorCode: 'HTTP_EXCEPTION' } }]);

    await expect(apiClient.post('/auth/login', {})).rejects.toMatchObject({
      status: 401,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('does not renew the session nor send it again when the current password is refused', async () => {
    csrf('t-5b');
    const post = vi.spyOn(axios, 'post');
    location.pathname = '/accounts/security';
    const sent = serve([
      { status: 401, data: { errorCode: 'CURRENT_PASSWORD_INCORRECT' } },
    ]);

    await expect(
      apiClient.post('/auth/change-password', {
        currentPassword: 'wrong one',
        newPassword: 'a new password',
      }),
    ).rejects.toMatchObject({
      status: 401,
      data: { errorCode: 'CURRENT_PASSWORD_INCORRECT' },
    });
    expect(post).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    // The person stays on the page, signed in.
    expect(location.href).toBe('/');
  });

  it.each([
    ['a passkey does not confirm the person', 'PASSKEY_REFUSED'],
    ['the appeal form of the sign-in page ran out', 'APPEAL_FORM_EXPIRED'],
  ])(
    'does not renew the session nor send it again when %s',
    async (_, errorCode) => {
      csrf('t-5d');
      const post = vi.spyOn(axios, 'post');
      const sent = serve([{ status: 401, data: { errorCode } }]);

      await expect(apiClient.post('/refused', {})).rejects.toMatchObject({
        status: 401,
        data: { errorCode },
      });
      expect(post).not.toHaveBeenCalled();
      expect(sent).toHaveLength(1);
      expect(location.href).toBe('/');
    },
  );

  // Without a session to renew, the refusal (a banned Profile, with the pass
  // of its appeal) would be lost behind the one of the renewal.
  it('says why a sign-in with a passkey is refused, without renewing a session', async () => {
    csrf('t-5e');
    const post = vi.spyOn(axios, 'post');
    serve([{ status: 401, data: { errorCode: 'ACCOUNT_BANNED' } }]);

    await expect(passkeyApi.verifyLogin({})).rejects.toMatchObject({
      status: 401,
      data: { errorCode: 'ACCOUNT_BANNED' },
    });
    expect(post).not.toHaveBeenCalled();
    expect(location.href).toBe('/');
  });

  it('still renews a session that expired while the password form was open', async () => {
    csrf('t-5c');
    const post = vi.spyOn(axios, 'post').mockResolvedValue({});
    const sent = serve([
      { status: 401, data: { errorCode: 'UNAUTHORIZED' } },
      { status: 200, data: { message: 'Password changed' } },
    ]);

    const res = await apiClient.post('/auth/change-password', {
      currentPassword: 'old password',
      newPassword: 'a new password',
    });

    expect(post).toHaveBeenCalledWith(
      expect.stringMatching(/\/auth\/refresh$/),
      {},
      expect.objectContaining({ withCredentials: true }),
    );
    expect(res.data).toEqual({ message: 'Password changed' });
    expect(sent).toHaveLength(2);
  });

  // How the server refuses to renew a session that is over.
  const sessionOver = () =>
    Object.assign(new Error('expired'), { response: { status: 401 } });

  it.each([
    ['there is no connection', undefined],
    ['the server is down', { status: 503 }],
    ['there were too many tries', { status: 429 }],
  ])(
    'signs nobody out when the session could not be renewed because %s',
    async (_, response) => {
      csrf('t-6b');
      vi.spyOn(axios, 'post').mockRejectedValue(
        new AxiosError('not now', '', undefined, undefined, response as never),
      );
      const signedOut = vi.fn();
      window.addEventListener('auth:unauthorized', signedOut);
      const before = location.href;
      serve([{ status: 401 }]);

      // In the shape the screens read, to say what went wrong.
      await expect(apiClient.get('/feed')).rejects.toMatchObject({
        message: 'not now',
        status: response?.status,
        isNetworkError: !response,
      });
      expect(signedOut).not.toHaveBeenCalled();
      expect(location.href).toBe(before);
      window.removeEventListener('auth:unauthorized', signedOut);
    },
  );

  it('sends the participant to sign in when the session cannot be renewed', async () => {
    csrf('t-6');
    vi.spyOn(axios, 'post').mockRejectedValue(sessionOver());
    const events: Array<{ type: string; detail: unknown }> = [];
    const listener = (e: Event) =>
      events.push({ type: e.type, detail: (e as CustomEvent).detail });
    window.addEventListener('auth:unauthorized', listener);
    location.pathname = '/feed';
    serve([{ status: 401 }]);

    await expect(apiClient.get('/feed')).rejects.toThrow('expired');

    // The sign-out it starts is told where to end, the same address.
    expect(events).toEqual([
      {
        type: 'auth:unauthorized',
        detail: { returnTo: '/accounts/login?next=%2Ffeed' },
      },
    ]);
    // Back to the feed after signing in again.
    expect(location.href).toBe('/accounts/login?next=%2Ffeed');
    window.removeEventListener('auth:unauthorized', listener);
  });

  it('sends the participant to sign in from an account settings page too, and back to it', async () => {
    csrf('t-7b');
    vi.spyOn(axios, 'post').mockRejectedValue(sessionOver());
    location.pathname = '/accounts/privacy';
    serve([{ status: 401 }]);

    await expect(apiClient.get('/profiles/me')).rejects.toThrow('expired');
    expect(location.href).toBe('/accounts/login?next=%2Faccounts%2Fprivacy');
  });

  it('keeps the query and fragment of the page the session ran out on', async () => {
    csrf('t-7c');
    vi.spyOn(axios, 'post').mockRejectedValue(sessionOver());
    location.pathname = '/ana';
    location.search = '?tab=tagged';
    location.hash = '#x';
    serve([{ status: 401 }]);

    await expect(apiClient.get('/profiles/ana')).rejects.toThrow('expired');
    expect(location.href).toBe(
      '/accounts/login?next=%2Fana%3Ftab%3Dtagged%23x',
    );
  });

  it('sends the participant from home to the plain sign-in page', async () => {
    csrf('t-7d');
    vi.spyOn(axios, 'post').mockRejectedValue(sessionOver());
    location.pathname = '/';
    serve([{ status: 401 }]);

    await expect(apiClient.get('/feed')).rejects.toThrow('expired');
    expect(location.href).toBe('/accounts/login');
  });

  it('does not redirect when already on a sign-in page', async () => {
    csrf('t-7');
    vi.spyOn(axios, 'post').mockRejectedValue(sessionOver());
    location.pathname = '/accounts/login';
    serve([{ status: 401 }]);

    await expect(apiClient.get('/profiles/me')).rejects.toThrow();
    expect(location.href).toBe('/');
  });

  it('on the staff panel renews through the staff endpoint and sends staff to /login', async () => {
    adminPanel.value = true;
    csrf('t-8');
    const post = vi.spyOn(axios, 'post').mockRejectedValue(sessionOver());
    const events: string[] = [];
    const listener = (e: Event) => events.push(e.type);
    window.addEventListener('auth:admin_unauthorized', listener);
    location.pathname = '/reports';
    serve([{ status: 401 }]);

    await expect(apiClient.get('/admin/reports')).rejects.toThrow();

    expect(post).toHaveBeenCalledWith(
      expect.stringMatching(/\/admin-auth\/refresh$/),
      {},
      expect.objectContaining({ withCredentials: true }),
    );
    expect(events).toEqual(['auth:admin_unauthorized']);
    expect(location.href).toBe('/login');
    window.removeEventListener('auth:admin_unauthorized', listener);
  });

  it('passes through errors it cannot retry: no request config, or a failed request setup', async () => {
    type Handlers = {
      handlers: Array<{ rejected?: (e: unknown) => Promise<unknown> }>;
    };
    const response = apiClient.interceptors.response as unknown as Handlers;
    const request = apiClient.interceptors.request as unknown as Handlers;
    const bare = new Error('no config');

    await expect(response.handlers[0].rejected?.(bare)).rejects.toBe(bare);
    await expect(request.handlers[0].rejected?.(bare)).rejects.toBe(bare);
  });

  it('tells the participant about a reached action limit', async () => {
    csrf('t-9');
    const body = {
      errorCode: 'ACTION_LIMIT_REACHED',
      details: { action: 'follow' },
    };
    serve([{ status: 429, data: body }]);

    await expect(apiClient.post('/follows', {})).rejects.toMatchObject({
      status: 429,
    });
    expect(notifyActionLimit).toHaveBeenCalledWith(
      429,
      body,
      expect.any(Function),
    );
  });
});
