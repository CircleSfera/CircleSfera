import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './api';
import { campaignsApi } from './campaigns.service';

vi.mock('./api', () => ({
  apiClient: {
    get: vi.fn(async () => ({ data: 'got' })),
    post: vi.fn(async () => ({ data: 'posted' })),
    patch: vi.fn(async () => ({ data: 'patched' })),
    delete: vi.fn(async () => ({ data: 'deleted' })),
  },
}));

const input = { name: 'x' } as never;

describe('campaignsApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['get', 'campaigns/access', () => campaignsApi.access()],
    ['get', 'campaigns/posts', () => campaignsApi.posts()],
    ['get', 'campaigns/c', () => campaignsApi.get('c')],
    ['post', 'campaigns', () => campaignsApi.create(input)],
    ['patch', 'campaigns/c', () => campaignsApi.update('c', input)],
    ['delete', 'campaigns/c', () => campaignsApi.remove('c')],
    ['post', 'campaigns/c/sets', () => campaignsApi.createSet('c', input)],
    ['patch', 'campaigns/sets/s', () => campaignsApi.updateSet('s', input)],
    ['delete', 'campaigns/sets/s', () => campaignsApi.removeSet('s')],
    [
      'post',
      'campaigns/sets/s/creatives',
      () => campaignsApi.createCreative('s', input),
    ],
    [
      'patch',
      'campaigns/creatives/a',
      () => campaignsApi.updateCreative('a', input),
    ],
    ['delete', 'campaigns/creatives/a', () => campaignsApi.removeCreative('a')],
    ['post', 'campaigns/c/payment', () => campaignsApi.pay('c', input)],
    ['post', 'campaigns/c/budget', () => campaignsApi.raiseBudget('c', input)],
    ['delete', 'campaigns/c/payment', () => campaignsApi.giveUpPayment('c')],
    ['post', 'campaigns/c/cancellation', () => campaignsApi.cancel('c')],
    [
      'get',
      'campaigns/c/payments/p/invoice',
      () => campaignsApi.invoice('c', 'p'),
    ],
    [
      'get',
      'campaigns/c/payments/p/credit-note',
      () => campaignsApi.creditNote('c', 'p'),
    ],
  ] as const)('%s %s', async (method, path, ask) => {
    await ask();
    expect(vi.mocked(apiClient[method]).mock.calls[0][0]).toBe(path);
    // The lists of ad blockers cut requests by these words.
    expect(path).not.toMatch(/\bads?\b/);
  });

  it('asks for the next page with its cursor, and gives what is inside', async () => {
    expect(await campaignsApi.list('next')).toBe('got');
    expect(apiClient.get).toHaveBeenCalledWith('campaigns', {
      params: { cursor: 'next' },
    });
  });
});
