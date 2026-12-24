import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type LiveRecordingStatus,
  liveRecordingsApi,
} from '../services/liveRecordings';
import { createTestQueryClient } from '../test/test-utils';
import { RECORDING_CHECK_MS, useRecordingLost } from './useRecordingLost';

vi.mock('../services/liveRecordings', () => ({
  liveRecordingsApi: { get: vi.fn() },
}));

const answers = (recordingStatus: LiveRecordingStatus) =>
  vi
    .mocked(liveRecordingsApi.get)
    .mockResolvedValue({ recordingStatus } as never);

const watch = (streamId: string | null, onLost: () => void) => {
  const client = createTestQueryClient();
  return renderHook(() => useRecordingLost(streamId, onLost), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
};
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('useRecordingLost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('says nothing while the live is recorded', async () => {
    const onLost = vi.fn();
    answers('RECORDING');
    watch('s1', onLost);
    await pass(3 * RECORDING_CHECK_MS);
    expect(liveRecordingsApi.get).toHaveBeenCalledWith('s1');
    expect(onLost).not.toHaveBeenCalled();
  });

  it.each(['FAILED', 'PROCESSING'] as const)(
    'tells once when the recording becomes %s with the live on air',
    async (status) => {
      const onLost = vi.fn();
      answers('RECORDING');
      watch('s1', onLost);
      await pass(100);
      answers(status);
      await pass(4 * RECORDING_CHECK_MS);
      expect(onLost).toHaveBeenCalledTimes(1);
    },
  );

  it('watches nothing without a live being recorded', async () => {
    watch(null, vi.fn());
    await pass(2 * RECORDING_CHECK_MS);
    expect(liveRecordingsApi.get).not.toHaveBeenCalled();
  });
});
