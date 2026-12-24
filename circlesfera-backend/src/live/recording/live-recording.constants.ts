import * as path from 'node:path';

/**
 * The most guest parts one broadcast's recording keeps, all its guests
 * together: each part is one more input of the replay.
 */
export const COHOST_PARTS_MAX = 20;

/**
 * The share of the disk kept free: below it nothing more is recorded, as a
 * full disk stops the database, and with it the whole app. Staff are alerted
 * before (DISK_ALERT_RATIO).
 */
export const RECORDING_FREE_DISK_SHARE = 0.08;

/**
 * The share of the disk a replay leaves free. Less than what stops the
 * recordings: making a replay is what lets the recorder's files go, so it
 * must still have room once nothing more is recorded. One larger than the
 * difference, of a very long live, waits until something else is deleted.
 */
export const REPLAY_FREE_DISK_SHARE = 0.03;

/**
 * One person's camera, upright, as a live is shown: 720 x 1280 at 30 frames a
 * second; a camera of another shape is fitted inside. A talking head moves
 * little, so 1.5 Mbps keeps it sharp; a key frame every 2 seconds lets the
 * replay be cut into 4-second pieces.
 */
export const RECORDING_ENCODING = {
  width: 720,
  height: 1280,
  framerate: 30,
  videoBitrateKbps: 1500,
  audioBitrateKbps: 96,
  keyFrameIntervalSec: 2,
} as const;

/** How long a recording the host neither published nor deleted is kept. */
export const RECORDING_KEPT_DAYS = 30;

/** The recorder's folder, as the recorder itself names it. */
export const RECORDER_FOLDER = '/out';

/**
 * The same folder, as this server reads it: LIVE_RECORDINGS_DIR, or
 * recordings/ beside uploads/.
 */
export const recordingsFolder = (): string =>
  process.env.LIVE_RECORDINGS_DIR || path.join(process.cwd(), 'recordings');

/** The recorder's file of a broadcast's host. */
export const hostFileName = (streamId: string): string =>
  `live-${streamId}-host.mp4`;

/**
 * The recorder's file of a guest's n-th time on air, counted from 1 for each
 * guest.
 */
export const guestFileName = (
  streamId: string,
  profileId: string,
  n: number,
): string => `live-${streamId}-guest-${profileId}-${n}.mp4`;

/**
 * Whether a file is one the recorder was asked to write for a guest of this
 * broadcast: named for the guest, or, before guests were named, numbered
 * for the broadcast's one co-host.
 */
export const isGuestFileName = (streamId: string, file: string): boolean => {
  const prefix = `live-${streamId}-`;
  return (
    file.startsWith(prefix) &&
    /^(?:cohost-\d+|guest-[0-9a-f-]{36}-\d+)\.mp4$/i.test(
      file.slice(prefix.length),
    )
  );
};
