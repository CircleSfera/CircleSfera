import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api';
import { useStoriesPlus } from './useStoriesPlus';

vi.mock('../services/api', () => ({ apiClient: { get: vi.fn() } }));

const get = vi.mocked(apiClient.get);

function show(enabled?: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 1 } },
  });
  return renderHook(() => useStoriesPlus(enabled), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  }).result;
}

describe('useStoriesPlus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('says what the server answers', async () => {
    get.mockResolvedValue({ data: { plus: true }, headers: {} });
    const result = show();

    expect(result.current).toEqual({ plus: false, known: false });
    await waitFor(() =>
      expect(result.current).toEqual({ plus: true, known: true }),
    );
    expect(get).toHaveBeenCalledWith('stories/plus');
  });

  it('takes an older answer the service worker had kept as not knowing', async () => {
    get.mockResolvedValue({
      data: { plus: true },
      headers: { 'x-from-cache': '1' },
    });
    const result = show();

    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(result.current).toEqual({ plus: false, known: false });
  });

  it('asks nothing while nothing needs it', () => {
    show(false);
    expect(get).not.toHaveBeenCalled();
  });
});
