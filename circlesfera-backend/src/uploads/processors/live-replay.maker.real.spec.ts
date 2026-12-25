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
import { LiveReplayMaker } from './live-replay.maker.js';

const STREAM = '11111111-2222-4333-8444-555555555555';
const ANA = 'aaaaaaaa-2222-4333-8444-555555555555';
const BEA = 'bbbbbbbb-2222-4333-8444-555555555555';
const EVA = 'eeeeeeee-2222-4333-8444-555555555555';
const STARTED = new Date('2026-10-27T12:00:00Z').getTime();

// The replay of a live, made by the real converter program from files as the
// recorder writes them: a picture or a sound in each. Skipped where the
// program is not installed; the server image carries it.
describe.skipIf(!hasFfmpeg)(
  'the replay of a live, made for real',
  { timeout: REAL_RUN_TIMEOUT_MS },
  () => {
    let folder: string;
    let recordings: string;
    let made = 0;
    let parts: Record<string, unknown>[] = [];

    const ffmpeg = (...args: string[]) =>
      execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);

    // A file of the recorder: whose, when it began in seconds of the live,
    // and what the converter writes in it.
    const recorded = (
      who: string | null,
      kind: 'VIDEO' | 'AUDIO',
      atSec: number,
      ...args: string[]
    ) => {
      const file = `live-${STREAM}-${who ? `guest-${who}` : 'host'}-TR_${parts.length}-1.${kind === 'VIDEO' ? 'webm' : 'ogg'}`;
      ffmpeg(...args, path.join(recordings, file));
      parts.push({
        role: who ? 'COHOST' : 'HOST',
        kind,
        file,
        profileId: who,
        startedAt: new Date(STARTED + atSec * 1000),
      });
    };
    const VP8 = ['-c:v', 'libvpx', '-b:v', '1M', '-deadline', 'realtime'];
    // A camera with one colour, upright unless it says otherwise.
    const camera = (
      who: string | null,
      colour: string,
      atSec: number,
      seconds: number,
      filter = 'null',
      size = '720x1280',
    ) =>
      recorded(
        who,
        'VIDEO',
        atSec,
        '-f',
        'lavfi',
        '-i',
        `color=c=${colour}:s=${size}:r=30:d=${seconds}`,
        '-vf',
        filter,
        '-fps_mode',
        'vfr',
        ...VP8,
      );
    // A microphone with a tone in each of the stretches given, in seconds from
    // its start, and nothing at all sent between them.
    const microphone = (
      who: string | null,
      atSec: number,
      ...heard: [number, number][]
    ) => {
      const list = path.join(folder, 'sounds.txt');
      const lines = heard.flatMap(([from, to], n) => {
        const piece = path.join(folder, `sound-${n}.ogg`);
        ffmpeg(
          '-f',
          'lavfi',
          '-i',
          `sine=frequency=440:sample_rate=48000:duration=${to - from}`,
          '-c:a',
          'libopus',
          piece,
        );
        const next = heard[n + 1];
        return [
          `file '${piece}'`,
          ...(next ? [`duration ${next[0] - from}`] : []),
        ];
      });
      fs.writeFileSync(list, ['ffconcat version 1.0', ...lines].join('\n'));
      const read = ['-f', 'concat', '-safe', '0', '-i', list];
      // Every piece of sound says when it is.
      const pages = ['-page_duration', '20000'];
      recorded(who, 'AUDIO', atSec, ...read, '-c:a', 'copy', ...pages);
    };

    // Makes the replay of what was recorded, and starts anew.
    const replay = async (): Promise<string> => {
      const root = path.join(folder, `made-${made++}`);
      const saved: { replayUrl: string }[] = [];
      const updateMany = async ({ data }: { data: { replayUrl: string } }) => {
        saved.push(data);
        return { count: 1 };
      };
      const maker = new LiveReplayMaker(
        {
          liveStream: {
            findUnique: async () => ({
              id: STREAM,
              hostId: 'host',
              recordingStatus: 'PROCESSING',
              recordingFile: parts[0].file,
              recordingDurationMs: 5000,
              recordingParts: parts,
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
        await maker.make(STREAM);
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        parts = [];
      }
      expect(fs.readdirSync(recordings)).toEqual([]);
      const file = path.join(root, saved[0].replayUrl);
      // The same as one video, whole and as long.
      const video = `${path.dirname(file)}.mp4`;
      expect(Math.abs(lengthOf(video) - lengthOf(file))).toBeLessThan(0.2);
      expect(seen(video, 0.5, 360, 320)).toBe(seen(file, 0.5, 360, 320));
      return file;
    };

    // The colour of a point of the replay at a moment.
    const seen = (file: string, atSec: number, x: number, y: number) => {
      const [red, green, blue] = execFileSync('ffmpeg', [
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
      if (red > 200 && green > 200 && blue > 200) return 'white';
      if (red < 40 && green < 40 && blue < 40) return 'black';
      if (red > 150 && green < 110 && blue < 110) return 'red';
      if (green > 150 && red < 110 && blue < 110) return 'green';
      if (blue > 150 && red < 110 && green < 110) return 'blue';
      return `${red},${green},${blue}`;
    };
    // Above, and below on the left and on the right.
    const screenAt = (file: string, atSec: number) => [
      seen(file, atSec, 360, 320),
      seen(file, atSec, 180, 960),
      seen(file, atSec, 540, 960),
    ];
    // Whether something is heard during a fifth of a second.
    const isHeard = (file: string, atSec: number) => {
      const { stderr } = spawnSync('ffmpeg', [
        '-i',
        file,
        '-vn',
        '-af',
        `atrim=${atSec}:${atSec + 0.2},volumedetect`,
        '-f',
        'null',
        '-',
      ]);
      const [, level] =
        /mean_volume: (-?[\d.]+|-inf) dB/.exec(String(stderr)) ?? [];
      return Number(level) > -40;
    };
    const lengthOf = (file: string) =>
      Number(
        execFileSync('ffprobe', [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          file,
        ]).toString(),
      );

    beforeAll(() => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'live-replay-real-'));
      recordings = path.join(folder, 'recordings');
      fs.mkdirSync(recordings);
    });

    afterAll(() => {
      fs.rmSync(folder, { recursive: true, force: true });
    });

    it('has the host fill the screen while alone, and the guests share the lower half only while they are on', async () => {
      camera(null, 'white', 0, 5);
      microphone(null, 0, [0, 5]);
      camera(ANA, 'red', 1, 2);
      camera(BEA, 'lime', 2, 2);
      const file = await replay();
      expect(screenAt(file, 0.5)).toEqual(['white', 'white', 'white']);
      expect(screenAt(file, 1.5)).toEqual(['white', 'red', 'red']);
      expect(screenAt(file, 2.5)).toEqual(['white', 'red', 'green']);
      expect(screenAt(file, 3.5)).toEqual(['white', 'green', 'green']);
      expect(screenAt(file, 4.5)).toEqual(['white', 'white', 'white']);
      expect(lengthOf(file)).toBeGreaterThan(4.7);
      expect(lengthOf(file)).toBeLessThan(5.3);
    });

    it('shows each of three guests in a column of their own', async () => {
      camera(null, 'white', 0, 3);
      camera(ANA, 'red', 0.2, 2.8);
      camera(BEA, 'lime', 0.5, 2.5);
      camera(EVA, 'blue', 1, 2);
      const file = await replay();
      expect([120, 360, 600].map((x) => seen(file, 2, x, 960))).toEqual([
        'red',
        'green',
        'blue',
      ]);
      expect(seen(file, 2, 360, 320)).toBe('white');
    });

    it('is black while the camera is off, and silent while the microphone is', async () => {
      camera(null, 'white', 0, 7, "select='not(between(t,2,4.5))'");
      microphone(null, 0, [0, 3], [5, 7]);
      const file = await replay();
      expect([1, 3, 4, 5.5].map((at) => seen(file, at, 360, 640))).toEqual([
        'white',
        'black',
        'black',
        'white',
      ]);
      // What comes after the silence is heard when it was said.
      expect(
        [1, 2.5, 3.5, 4.5, 5.5, 6.5].map((at) => isHeard(file, at)),
      ).toEqual([true, true, false, false, true, true]);
    });

    it('puts what comes after a long silence where it was said, for everyone', async () => {
      camera(null, 'white', 0, 1);
      microphone(null, 0, [0, 2], [40, 42], [80, 82]);
      microphone(ANA, 5, [0, 1], [55, 56]);
      const file = await replay();
      expect(
        [1, 3, 5.5, 39.5, 41, 43, 60.5, 62, 79.5, 81].map((at) =>
          isHeard(file, at),
        ),
      ).toEqual([
        true,
        false,
        true,
        false,
        true,
        false,
        true,
        false,
        false,
        true,
      ]);
    });

    it('goes on where it was when the connection was lost and came back', async () => {
      camera(null, 'white', 0, 2);
      microphone(null, 0, [0, 2]);
      camera(null, 'red', 4, 2);
      microphone(null, 4, [0, 2]);
      camera(ANA, 'lime', 1, 1);
      camera(ANA, 'blue', 4, 1);
      const file = await replay();
      expect(screenAt(file, 1.5)).toEqual(['white', 'green', 'green']);
      // The guest keeps their place while they are away for a moment.
      expect(screenAt(file, 3)).toEqual(['black', 'black', 'black']);
      expect(screenAt(file, 4.5)).toEqual(['red', 'blue', 'blue']);
      expect(screenAt(file, 5.5)).toEqual(['red', 'red', 'red']);
      expect([1, 3, 5].map((at) => isHeard(file, at))).toEqual([
        true,
        false,
        true,
      ]);
      expect(lengthOf(file)).toBeGreaterThan(5.7);
    });

    it('cuts a file still going on when the next one of the same person begins', async () => {
      camera(null, 'white', 0, 4);
      camera(null, 'red', 2, 3);
      const file = await replay();
      expect([1.5, 2.5, 4.5].map((at) => seen(file, at, 360, 640))).toEqual([
        'white',
        'red',
        'red',
      ]);
      expect(lengthOf(file)).toBeLessThan(5.3);
    });

    it('places a picture when it came, not when the recorder began to listen', async () => {
      microphone(null, 0, [0, 4]);
      camera(null, 'white', 0, 4, 'setpts=PTS+2/TB');
      const file = await replay();
      expect([1, 1.8, 2.2, 3].map((at) => seen(file, at, 360, 640))).toEqual([
        'black',
        'black',
        'white',
        'white',
      ]);
    });

    it('goes on when the picture changes its size and its shape', async () => {
      const list = path.join(folder, 'sizes.txt');
      const sizes = [
        ['white', '180x320'],
        ['red', '720x1280'],
        ['lime', '1280x720'],
        ['blue', '360x640'],
      ];
      fs.writeFileSync(
        list,
        sizes
          .map(([colour, size], n) => {
            const piece = path.join(folder, `size-${n}.webm`);
            ffmpeg(
              '-f',
              'lavfi',
              '-i',
              `color=c=${colour}:s=${size}:r=30:d=1`,
              ...VP8,
              piece,
            );
            return `file '${piece}'\nduration 1\n`;
          })
          .join(''),
      );
      recorded(
        null,
        'VIDEO',
        0,
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        list,
        '-c',
        'copy',
      );
      camera(ANA, 'white', 0, 0.2);
      const file = await replay();
      expect(
        [0.6, 1.5, 2.5, 3.5].map((at) => seen(file, at, 360, 640)),
      ).toEqual(['white', 'red', 'green', 'blue']);
      // One lying down is fitted inside, with black above and below.
      expect(seen(file, 2.5, 360, 100)).toBe('black');
      expect(seen(file, 3.5, 360, 100)).toBe('blue');
    });

    it('only hears a guest whose camera was off all along', async () => {
      camera(null, 'white', 0, 4);
      microphone(ANA, 1, [0, 2]);
      camera(BEA, 'red', 1, 2);
      const file = await replay();
      expect(screenAt(file, 2)).toEqual(['white', 'red', 'red']);
      expect([0.3, 2, 3.5].map((at) => isHeard(file, at))).toEqual([
        false,
        true,
        false,
      ]);
    });

    it('is made of a host who was only heard', async () => {
      microphone(null, 0, [0, 3]);
      const file = await replay();
      expect(seen(file, 1.5, 360, 640)).toBe('black');
      expect(isHeard(file, 1.5)).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(file), 'thumb.jpg'))).toBe(
        true,
      );
    });
  },
);
