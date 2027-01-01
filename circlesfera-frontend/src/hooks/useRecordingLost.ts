import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { liveRecordingsApi } from '../services/liveRecordings';
import { queryKeys } from '../utils/queryKeys';

/** How often the recording of a live on air is looked at. */
export const RECORDING_CHECK_MS = 30_000;

/**
 * While a live that is being recorded is on air, tells once if it stops being
 * recorded: the recorder can refuse it a moment after it starts, or stop
 * later, and the live goes on. Watches nothing without a stream.
 */
export function useRecordingLost(
  streamId: string | null,
  onLost: () => void,
): void {
  const { data } = useQuery({
    queryKey: queryKeys.liveRecording(streamId),
    queryFn: () => liveRecordingsApi.get(streamId as string),
    enabled: streamId !== null,
    refetchInterval: (query) =>
      (query.state.data?.recordingStatus ?? 'RECORDING') === 'RECORDING'
        ? RECORDING_CHECK_MS
        : false,
    // One small answer, kept: leaving the screen leaves no timer behind.
    gcTime: Number.POSITIVE_INFINITY,
  });
  const lost =
    streamId !== null &&
    data !== undefined &&
    data.recordingStatus !== 'RECORDING';
  const tell = useRef(onLost);
  tell.current = onLost;
  useEffect(() => {
    if (lost) tell.current();
  }, [lost]);
}
