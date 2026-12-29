import * as path from 'node:path';
import { BadRequestException, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { LOCAL_UPLOAD_URL } from '../constants/local-upload.constants.js';
import {
  assertMediaDurationInRange,
  type MediaDurationKind,
} from '../constants/media-duration.constants.js';
import { ffprobe, withTimeout } from '../media/ffmpeg-runner.js';

const logger = new Logger('MediaDuration');

// A person waits for this while their post or story is created: a file or
// address that ffprobe cannot read in this time is refused, and ffprobe is
// stopped, instead of holding the request open.
export const PROBE_TIME_LIMIT_MS = 30_000;

/** Whether the storage in use calls an address one of its own files. */
export type OwnsUrl = (url: string) => boolean;

/**
 * What the video programs are given to read for a stored address, the only
 * place that decides it: the path of a file this server keeps on its disk,
 * also when another storage is in use now, or the https address of a file of
 * the storage in use. Null for anything else: it is never read.
 */
export function mediaInputPath(url: string, ownsUrl: OwnsUrl): string | null {
  if (LOCAL_UPLOAD_URL.test(url)) {
    const root = path.resolve(process.cwd(), 'uploads');
    const resolved = path.resolve(root, path.basename(url));
    return resolved.startsWith(root + path.sep) ? resolved : null;
  }
  return url.startsWith('https://') && ownsUrl(url) ? url : null;
}

/**
 * As mediaInputPath, for whoever is about to read it: anything else is
 * refused, and a job that asked for it is not tried again, as it would be
 * refused every time.
 */
export function resolveMediaInputPath(url: string, ownsUrl: OwnsUrl): string {
  const input = mediaInputPath(url, ownsUrl);
  if (input === null) {
    throw new UnrecoverableError('The media is not a file of this storage');
  }
  return input;
}

export async function probeMediaDurationSec(
  url: string,
  ownsUrl: OwnsUrl,
): Promise<number> {
  const input = resolveMediaInputPath(url, ownsUrl);
  const metadata = await withTimeout(
    PROBE_TIME_LIMIT_MS,
    'ffprobe_timeout',
    (signal) => ffprobe(input, { signal }),
  );
  // ffprobe writes "N/A" or nothing when it cannot tell the length.
  const reported = metadata.format?.duration;
  const duration =
    typeof reported === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(reported)
      ? Number(reported)
      : Number.NaN;
  if (!Number.isFinite(duration)) {
    throw new Error('ffprobe_no_duration');
  }
  return duration;
}

export async function assertVideoUrlDuration(
  kind: MediaDurationKind,
  url: string,
  ownsUrl: OwnsUrl,
): Promise<void> {
  let durationSec: number;
  try {
    durationSec = await probeMediaDurationSec(url, ownsUrl);
  } catch (err) {
    logger.warn(
      `Could not probe duration for ${url}: ${err instanceof Error ? err.message : String(err)}`,
    );
    throw new BadRequestException('MEDIA_DURATION_PROBE_FAILED');
  }

  const result = assertMediaDurationInRange(kind, durationSec);
  if (!result.ok) {
    throw new BadRequestException(result.code);
  }
}
