import * as path from 'node:path';
import { BadRequestException, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ffprobe } from '../media/ffmpeg-runner.js';
import {
  assertVideoUrlDuration,
  mediaInputPath,
  PROBE_TIME_LIMIT_MS,
  probeMediaDurationSec,
  resolveMediaInputPath,
} from './media-duration.util.js';

vi.mock('../media/ffmpeg-runner.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../media/ffmpeg-runner.js')>()),
  ffprobe: vi.fn(),
}));

const probed = (duration?: string) =>
  vi.mocked(ffprobe).mockResolvedValue({ format: { duration }, streams: [] });

const ID = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
const OTHER_ID = '0eff3516-d0bc-480f-8de9-33a24b7ded2a';
const VIDEO = `/uploads/${ID}.mp4`;
const VIDEO_PATH = path.join(process.cwd(), 'uploads', `${ID}.mp4`);
/** A storage that keeps its files on a server of its own. */
const ownsUrl = (url: string) => /^https?:\/\/cdn\.example\.com\//.test(url);
const ownsAll = () => true;
const ownsNone = () => false;

describe('media duration', () => {
  beforeEach(() => {
    vi.mocked(ffprobe).mockReset();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads a file kept on this server from the uploads folder, whichever storage is in use', () => {
    expect(resolveMediaInputPath(VIDEO, ownsAll)).toBe(VIDEO_PATH);
    expect(resolveMediaInputPath(VIDEO, ownsNone)).toBe(VIDEO_PATH);
  });

  it.each(['https://cdn.example.com/a.mp4', 'http://cdn.example.com/a.mp4'])(
    'reads a file of the storage in use at its full address: %s',
    (address) => {
      expect(resolveMediaInputPath(address, ownsUrl)).toBe(address);
      expect(() => resolveMediaInputPath(address, ownsNone)).toThrow(
        UnrecoverableError,
      );
    },
  );

  // Whatever the storage answers of them.
  it.each([
    `/uploads/${ID}/../${OTHER_ID}.mp4`,
    `/uploads/../${OTHER_ID}.mp4`,
    `/uploads/${ID}.mp4?a`,
    `/uploads/${ID}.mp4#a`,
    `/uploads/%2e%2e/${ID}.mp4`,
    `/uploads\\${ID}.mp4`,
    `uploads/${ID}.mp4`,
    `//cdn.example.com/${ID}.mp4`,
    `/uploads/${ID}/master.m3u8`,
    '/uploads/a.mp4',
    '/srv/a.mp4',
    'file:///srv/a.mp4',
    '-version',
    '',
  ])('gives the video programs no other text to read: %s', async (text) => {
    expect(mediaInputPath(text, ownsAll)).toBeNull();
    expect(() => resolveMediaInputPath(text, ownsAll)).toThrow(
      UnrecoverableError,
    );
    await expect(probeMediaDurationSec(text, ownsAll)).rejects.toThrow(
      UnrecoverableError,
    );
    await expect(
      assertVideoUrlDuration('POST', text, ownsAll),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ffprobe).not.toHaveBeenCalled();
  });

  it('answers the length ffprobe reports for the file, in seconds', async () => {
    probed('12.480000');

    await expect(probeMediaDurationSec(VIDEO, ownsAll)).resolves.toBe(12.48);
    expect(ffprobe).toHaveBeenCalledWith(VIDEO_PATH, {
      signal: expect.any(AbortSignal),
    });
  });

  it('gives up after its time limit and stops ffprobe', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      vi.mocked(ffprobe).mockImplementation((_input, options) => {
        signal = options?.signal;
        return new Promise(() => {});
      });

      const probe = probeMediaDurationSec(
        'https://cdn.example.com/a.mp4',
        ownsUrl,
      );
      const refused = expect(probe).rejects.toThrow('ffprobe_timeout');
      await vi.advanceTimersByTimeAsync(PROBE_TIME_LIMIT_MS);

      await refused;
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['not known', 'N/A'],
    ['missing', undefined],
  ])('refuses a length that is %s', async (_why, duration) => {
    probed(duration);

    await expect(probeMediaDurationSec(VIDEO, ownsAll)).rejects.toThrow(
      'ffprobe_no_duration',
    );
  });

  it('refuses when nothing is reported of the format', async () => {
    vi.mocked(ffprobe).mockResolvedValue({});

    await expect(probeMediaDurationSec(VIDEO, ownsAll)).rejects.toThrow(
      'ffprobe_no_duration',
    );
  });

  it('passes on a failure of ffprobe', async () => {
    vi.mocked(ffprobe).mockRejectedValue(
      new Error('ffprobe exited with code 1'),
    );

    await expect(probeMediaDurationSec(VIDEO, ownsAll)).rejects.toThrow(
      'ffprobe exited with code 1',
    );
  });

  it('accepts a video whose length is in range', async () => {
    probed('10.000000');

    await expect(
      assertVideoUrlDuration('STORY', VIDEO, ownsAll),
    ).resolves.toBeUndefined();
  });

  it('refuses a video whose length is out of range', async () => {
    probed('100000.000000');

    await expect(
      assertVideoUrlDuration('STORY', VIDEO, ownsAll),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['an error', new Error('ffprobe exited with code 1')],
    ['something else', 'broken'],
  ])(
    'refuses a video whose length cannot be read, on %s',
    async (_what, failure) => {
      vi.mocked(ffprobe).mockRejectedValue(failure);

      await expect(
        assertVideoUrlDuration('STORY', VIDEO, ownsAll),
      ).rejects.toThrow('MEDIA_DURATION_PROBE_FAILED');
    },
  );
});
