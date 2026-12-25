import { apiClient as api } from './api';

/** Where the recording of a broadcast is. */
export type LiveRecordingStatus =
  'NONE' | 'RECORDING' | 'PROCESSING' | 'READY' | 'FAILED' | 'SKIPPED_LIMIT';

export interface LiveRecording {
  id: string;
  title: string | null;
  // Who the live was for: only one for everyone can be shared.
  audience: 'EVERYONE' | 'CLOSE_FRIENDS' | 'PRACTICE';
  startedAt: string;
  endedAt: string | null;
  recordingStatus: LiveRecordingStatus;
  recordingDurationMs: number | null;
  replayUrl: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  // The post it was shared as.
  postId: string | null;
  // Days before a recording not shared is deleted; null once shared.
  daysLeft: number | null;
}

export const liveRecordingsApi = {
  /** The recording of one of the host's own broadcasts. */
  get: async (streamId: string) =>
    (await api.get<LiveRecording>(`/live-recordings/${streamId}`)).data,

  /** The host's archive: recordings not shared, with the days left. */
  listMine: async () =>
    (await api.get<LiveRecording[]>('/live-recordings/mine')).data,

  /** Makes a post of the recording, with those words. */
  share: async (streamId: string, caption: string) =>
    (
      await api.post<{ publishedAt: string; postId: string | null }>(
        `/live-recordings/${streamId}/publish`,
        { caption },
      )
    ).data,

  remove: async (streamId: string) =>
    (await api.delete<{ success: boolean }>(`/live-recordings/${streamId}`))
      .data,
};

/** Whether its host can make a post of it, which anyone may see. */
export const canShareRecording = ({ audience }: LiveRecording) =>
  audience === 'EVERYONE';

/** The recording as one video, to download it. */
export function recordingFile(replayUrl: string): string {
  return replayUrl.replace(/\/[^/]*\.m3u8$/, '.mp4');
}

/** A length as m:ss or h:mm:ss. */
export function recordingLength(ms: number | null): string {
  if (!ms || ms < 0) return '0:00';
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}
