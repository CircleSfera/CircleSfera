import * as Sentry from '@sentry/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/react', () => ({
  init: vi.fn(),
  reactRouterV6BrowserTracingIntegration: vi.fn(() => ({})),
  replayIntegration: vi.fn(() => ({})),
}));
vi.mock('./utils/cookieConsent', () => ({
  getCookieConsent: () => ({ analytics: true }),
}));
vi.mock('./utils/sentryHost', () => ({ isOwnHost: () => true }));

describe('initSentry', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.mocked(Sentry.init).mockClear();
  });

  it('names the commit the app was built from as the release', async () => {
    vi.stubEnv('VITE_SENTRY_RELEASE', 'abc123');
    const { initSentry } = await import('./sentry');
    initSentry();
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({ release: 'abc123' }),
    );
  });

  it('sends no grant of a stored file, from errors, spans, breadcrumbs or replays', async () => {
    const { initSentry } = await import('./sentry');
    initSentry();
    const options = vi.mocked(Sentry.init).mock.calls[0][0] as Record<
      string,
      (value: unknown) => unknown
    >;
    const replayOptions = vi.mocked(Sentry.replayIntegration).mock
      .calls[0][0] as Record<string, (value: unknown) => unknown>;
    const address = 'https://localhost/uploads/g/GRANTsecret/photo.jpg';

    const sent = [
      options.beforeSend({ request: { url: address } }),
      options.beforeSendSpan({ name: `GET ${address}` }),
      options.beforeBreadcrumb({ category: 'xhr', data: { url: address } }),
      replayOptions.beforeAddRecordingEvent({
        type: 5,
        data: { tag: 'performanceSpan', payload: { description: address } },
      }),
    ];

    expect(JSON.stringify(sent)).not.toContain('GRANTsecret');
    expect(JSON.stringify(sent)).toContain('/uploads/g/-/photo.jpg');
  });

  it('names no release when the build had none', async () => {
    vi.stubEnv('VITE_SENTRY_RELEASE', '');
    const { initSentry } = await import('./sentry');
    initSentry();
    expect(vi.mocked(Sentry.init).mock.calls[0][0]).toMatchObject({
      release: undefined,
    });
  });
});
