import * as path from 'node:path';

/**
 * The most files one person's camera and microphone leave in a broadcast's
 * recording. Each time their connection is lost they send anew, in two more:
 * far more than a bad connection makes, and few enough that nobody fills the
 * recorder by going on and off.
 */
export const PERSON_PARTS_MAX = 200;

/**
 * How many times the recorder is asked for one picture or sound, a minute
 * apart: it may be full, and have room once others end.
 */
export const TRACK_TRIES_MAX = 30;

/**
 * After how many of them, with nothing else of the host's kept, the broadcast
 * counts as not recorded, and its host is told.
 */
export const UNRECORDED_TRIES = 3;

/**
 * The share of the disk kept free: below it nothing more is recorded. Well
 * above what the health check asks for (DISK_ALERT_RATIO): past that check no
 * new version of the app can go out, and recordings alone must never get
 * there.
 */
export const RECORDING_FREE_DISK_SHARE = 0.17;

/**
 * The share of the disk a replay leaves free. Less than what stops the
 * recordings: making a replay is what lets the recorder's files go, so it
 * must still have room once nothing more is recorded. One larger than the
 * difference, of a very long live, waits until something else is deleted.
 */
export const REPLAY_FREE_DISK_SHARE = 0.12;

/**
 * The file, in the folder of a replay being made, that says so and names its
 * broadcast. It goes once the replay is saved. A folder that still has it
 * when its broadcast waits for nothing is what a try cut short left behind.
 */
export const REPLAY_BEING_MADE_FILE = '.being-made';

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

/**
 * What the recorder adds to the name it is given, by what it writes: a
 * picture as it was sent (VP8, or H.264) or a sound.
 */
export const PART_EXTENSIONS = ['.webm', '.mp4', '.ogg'] as const;

/** What the live service calls a picture or a sound someone sends. */
const TRACK_ID = /^TR_[0-9A-Za-z]+$/;
export const isTrackId = (trackId: string): boolean => TRACK_ID.test(trackId);

/**
 * The name of the file of a picture or a sound the host (with no Profile) or
 * a guest sends, the n-th time it is recorded, without its extension.
 */
export const partFileName = (
  streamId: string,
  guestProfileId: string | null,
  trackId: string,
  n: number,
): string =>
  `live-${streamId}-${guestProfileId ? `guest-${guestProfileId}` : 'host'}-${trackId}-${n}`;

/** Whether a file is one the recorder was asked to write for a broadcast. */
export const isPartFile = (streamId: string, file: string): boolean => {
  const prefix = `live-${streamId}-`;
  return (
    file.startsWith(prefix) &&
    /^(?:host|guest-[0-9a-f-]{36})-TR_[0-9A-Za-z]+-\d+\.(?:webm|mp4|ogg)$/i.test(
      file.slice(prefix.length),
    )
  );
};
