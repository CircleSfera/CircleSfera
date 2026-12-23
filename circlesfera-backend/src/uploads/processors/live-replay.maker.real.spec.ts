import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  hasFfmpeg,
  REAL_RUN_TIMEOUT_MS,
} from '../../common/testing/real-ffmpeg.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StoredFilesService } from '../services/stored-files.service.js';
import { composeArgs, LiveReplayMaker } from './live-replay.maker.js';

// The replay of a live with three guests, made by the real converter
// program. Skipped where the program is not installed; the server image
// carries it.
describe.skipIf(!hasFfmpeg)(
  'the replay of a live with guests, made for real',
  { timeout: REAL_RUN_TIMEOUT_MS },
  () => {
    let folder: string;
    // A person's recording: one colour, upright, with a tone.
    const recording = (name: string, colour: string, seconds: number) => {
      const file = path.join(folder, name);
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${colour}:s=720x1280:r=30:d=${seconds}`,
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:duration=${seconds}`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        file,
      ]);
      return file;
    };
    // The colour of one pixel of the replay at a moment, as red, green, blue.
    const pixel = (file: string, atSec: number, x: number, y: number) => {
      const raw = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-ss',
        String(atSec),
        '-i',
        file,
        '-frames:v',
        '1',
        '-vf',
        `crop=2:2:${x}:${y}`,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-',
      ]);
      return [raw[0], raw[1], raw[2]];
    };

    beforeAll(() => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'live-replay-real-'));
    });

    afterAll(() => {
      fs.rmSync(folder, { recursive: true, force: true });
    });

    it('has the host fill the screen while alone, and the guests share the lower half only while they are on', () => {
      const host = recording('alone.mp4', 'white', 5);
      const out = path.join(folder, 'moments');
      fs.mkdirSync(out);
      const playlist = path.join(out, 'master.m3u8');

      // Red on from 1 s to 3 s, green from 2 s to 4 s; green's recording goes
      // on past what it is said to last, as one closed late would.
      execFileSync('ffmpeg', [
        '-v',
        'error',
        ...composeArgs(
          { file: host, audio: false },
          [
            {
              file: recording('red.mp4', 'red', 2),
              audio: false,
              offsetMs: 1000,
              durationMs: 2000,
              column: 0,
            },
            {
              file: recording('green.mp4', 'lime', 6),
              audio: false,
              offsetMs: 2000,
              durationMs: 2000,
              column: 1,
            },
          ],
          out,
          playlist,
        ),
      ]);

      const seen = (atSec: number, x: number, y: number) => {
        const [red, green, blue] = pixel(playlist, atSec, x, y);
        if (red > 200 && green > 200 && blue > 200) return 'white';
        if (red > 150 && green < 110 && blue < 110) return 'red';
        if (green > 150 && red < 110 && blue < 110) return 'green';
        return `${red},${green},${blue}`;
      };
      // Above, and below on the left and on the right, at each moment.
      const screenAt = (atSec: number) => [
        seen(atSec, 360, 320),
        seen(atSec, 180, 960),
        seen(atSec, 540, 960),
      ];
      expect(screenAt(0.5)).toEqual(['white', 'white', 'white']);
      expect(screenAt(1.5)).toEqual(['white', 'red', 'red']);
      expect(screenAt(2.5)).toEqual(['white', 'red', 'green']);
      expect(screenAt(3.5)).toEqual(['white', 'green', 'green']);
      expect(screenAt(4.5)).toEqual(['white', 'white', 'white']);

      // It ends with the host's recording, not with a guest's.
      const duration = Number(
        execFileSync('ffprobe', [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          playlist,
        ]).toString(),
      );
      expect(duration).toBeGreaterThan(4.5);
      expect(duration).toBeLessThan(5.5);
    });

    it('is made, with their sound, when a guest’s recording has no picture', async () => {
      const stream = '11111111-2222-4333-8444-555555555555';
      const [ana, bea] = [
        'aaaaaaaa-2222-4333-8444-555555555555',
        'bbbbbbbb-2222-4333-8444-555555555555',
      ];
      const make = (name: string, ...args: string[]) =>
        execFileSync('ffmpeg', [
          '-v',
          'error',
          '-y',
          ...args,
          path.join(recordings, name),
        ]);
      const root = path.join(folder, 'no-picture');
      const recordings = path.join(root, 'recordings');
      fs.mkdirSync(recordings, { recursive: true });
      // The host with no sound, so what is heard is the guest's; Ana with
      // her camera off all along; Bea with only her camera.
      const colour = (name: string, value: string, seconds: number) =>
        make(
          name,
          '-f',
          'lavfi',
          '-i',
          `color=c=${value}:s=720x1280:r=30:d=${seconds}`,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
        );
      const names = {
        host: `live-${stream}-host.mp4`,
        ana: `live-${stream}-guest-${ana}-1.mp4`,
        bea: `live-${stream}-guest-${bea}-1.mp4`,
      };
      colour(names.host, 'white', 4);
      make(
        names.ana,
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-c:a',
        'aac',
      );
      colour(names.bea, 'red', 2);

      const startedAt = new Date('2026-10-27T12:00:00Z');
      const joinedAt = new Date(startedAt.getTime() + 1000);
      const guest = (file: string, profileId: string) => ({
        role: 'COHOST',
        file,
        profileId,
        startedAt: joinedAt,
        durationMs: 2000,
      });
      const saved: { replayUrl: string }[] = [];
      const updateMany = async ({ data }: { data: { replayUrl: string } }) => {
        saved.push(data);
        return { count: 1 };
      };
      const maker = new LiveReplayMaker(
        {
          liveStream: {
            findUnique: async () => ({
              id: stream,
              hostId: 'host',
              recordingStatus: 'PROCESSING',
              recordingFile: names.host,
              recordingDurationMs: 4000,
              recordingParts: [
                { role: 'HOST', file: names.host, startedAt },
                guest(names.ana, ana),
                guest(names.bea, bea),
              ],
            }),
          },
          $transaction: async (run: (tx: unknown) => unknown) =>
            run({ liveStream: { updateMany } }),
        } as unknown as PrismaService,
        { record: async () => undefined } as unknown as StoredFilesService,
      );
      vi.spyOn(process, 'cwd').mockReturnValue(root);
      vi.stubEnv('LIVE_RECORDINGS_DIR', recordings);
      try {
        await maker.make(stream);
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      }

      const playlist = path.join(root, saved[0].replayUrl);
      // Bea alone has the lower half, all of it.
      for (const x of [120, 600]) {
        const [red, green, blue] = pixel(playlist, 2, x, 960);
        expect([red > 150, green < 110, blue < 110]).toEqual([
          true,
          true,
          true,
        ]);
      }
      // How loud half a second of the replay is, in decibels.
      const loudness = (atSec: number) => {
        const { stderr } = spawnSync('ffmpeg', [
          '-i',
          playlist,
          '-vn',
          '-af',
          `atrim=${atSec}:${atSec + 0.5},volumedetect`,
          '-f',
          'null',
          '-',
        ]);
        return Number(/mean_volume: (-?[\d.]+) dB/.exec(String(stderr))?.[1]);
      };
      expect(loudness(0.2)).toBeLessThan(-60);
      expect(loudness(1.8)).toBeGreaterThan(-40);
      expect(fs.readdirSync(recordings)).toEqual([]);
    });

    it('keeps the host above and each guest in their own column below, upright 9:16', () => {
      const host = recording('host.mp4', 'white', 4);
      const out = path.join(folder, 'out');
      fs.mkdirSync(out);
      const playlist = path.join(out, 'master.m3u8');

      execFileSync('ffmpeg', [
        '-v',
        'error',
        ...composeArgs(
          { file: host, audio: true },
          [
            {
              file: recording('a.mp4', 'red', 4),
              audio: true,
              offsetMs: 0,
              durationMs: 4000,
              column: 0,
            },
            {
              file: recording('b.mp4', 'lime', 3),
              audio: true,
              offsetMs: 500,
              durationMs: 3000,
              column: 1,
            },
            {
              file: recording('c.mp4', 'blue', 2),
              audio: true,
              offsetMs: 1000,
              durationMs: 2000,
              column: 2,
            },
          ],
          out,
          playlist,
        ),
      ]);

      const probe = JSON.parse(
        execFileSync('ffprobe', [
          '-v',
          'error',
          '-show_streams',
          '-show_format',
          '-of',
          'json',
          playlist,
        ]).toString(),
      ) as {
        format: { duration: string };
        streams: { codec_type: string; width?: number; height?: number }[];
      };
      const video = probe.streams.find((s) => s.codec_type === 'video');
      expect([video?.width, video?.height]).toEqual([720, 1280]);
      expect(probe.streams.some((s) => s.codec_type === 'audio')).toBe(true);
      // As long as the host's recording.
      expect(Number(probe.format.duration)).toBeGreaterThan(3.5);
      expect(Number(probe.format.duration)).toBeLessThan(4.5);

      // At 1.5 s everyone is on: white above; red, green, blue below.
      const strong = (rgb: number[], channel: number) =>
        rgb[channel] > 150 &&
        rgb.every((value, other) => other === channel || value < 110);
      expect(pixel(playlist, 1.5, 360, 320).every((v) => v > 200)).toBe(true);
      expect(strong(pixel(playlist, 1.5, 120, 960), 0)).toBe(true);
      expect(strong(pixel(playlist, 1.5, 360, 960), 1)).toBe(true);
      expect(strong(pixel(playlist, 1.5, 600, 960), 2)).toBe(true);
      // At 0.2 s only the first guest had joined: the lower half is theirs.
      expect(strong(pixel(playlist, 0.2, 600, 960), 0)).toBe(true);
    });
  },
);
