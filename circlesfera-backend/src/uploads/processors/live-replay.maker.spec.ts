import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RefusedFileError,
  runFfmpeg,
  stretchesOf,
} from '../../common/media/ffmpeg-runner.js';
import { RECORDING_FREE_DISK_SHARE } from '../../live/recording/live-recording.constants.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StoredFilesService } from '../services/stored-files.service.js';
import {
  composeArgs,
  guestPeriods,
  LiveReplayMaker,
  listOf,
  placeInColumns,
  type ReplaySource,
} from './live-replay.maker.js';

vi.mock('../../common/media/ffmpeg-runner.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../common/media/ffmpeg-runner.js')
    >();
  return {
    ...actual,
    stretchesOf: vi.fn(),
    runFfmpeg: vi.fn(async () => undefined),
  };
});

const STREAM = '11111111-2222-4333-8444-555555555555';
const FILE = `live-${STREAM}-host-TR_V1-1.webm`;
const SOUND = `live-${STREAM}-host-TR_A1-1.ogg`;
const ANA = 'aaaaaaaa-2222-4333-8444-555555555555';
const BEA = 'bbbbbbbb-2222-4333-8444-555555555555';
const CAI = 'cccccccc-2222-4333-8444-555555555555';
const DAN = 'dddddddd-2222-4333-8444-555555555555';
const guestFile = (profileId: string, track: string, ending = 'webm') =>
  `live-${STREAM}-guest-${profileId}-TR_${track}-1.${ending}`;
const AT = new Date('2026-10-27T12:00:00Z');
const later = (ms: number) => new Date(AT.getTime() + ms);

describe('LiveReplayMaker', () => {
  let root: string;
  let recordings: string;
  const tx = {
    liveStream: { updateMany: vi.fn() },
  };
  const prisma = {
    liveStream: { findUnique: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const storedFiles = { record: vi.fn(async () => undefined) };
  const maker = new LiveReplayMaker(
    prisma as unknown as PrismaService,
    storedFiles as unknown as StoredFilesService,
  );
  const hostPart = (file: string, startedAt = AT) => ({
    role: 'HOST',
    kind: file.endsWith('.ogg') ? 'AUDIO' : 'VIDEO',
    file,
    startedAt,
    endedAt: null as Date | null,
    profileId: null as string | null,
  });
  const guestPart = (file: string, startedAt: Date, profileId: string) => ({
    ...hostPart(file, startedAt),
    role: 'COHOST',
    profileId,
  });
  const waiting = (over: Record<string, unknown> = {}) => ({
    id: STREAM,
    hostId: 'host-1',
    recordingStatus: 'PROCESSING',
    recordingFile: FILE,
    recordingDurationMs: 90_000,
    recordingParts: [hostPart(FILE)],
    ...over,
  });
  // What the lists given to the converter say, by their name: they are gone
  // once the replay is made.
  let lists: Record<string, string>;
  // And what it was told to do with them.
  let graph: string;
  // When each file holds something, in seconds from its start.
  let holds: Record<string, [number, number][]>;
  const listsIn = (args: readonly string[]) => {
    for (const [at, arg] of args.entries()) {
      if (arg === '-/filter_complex') {
        graph = fs.readFileSync(args[at + 1], 'utf8');
      }
      if (arg !== '-i' || !args[at + 1].endsWith('.txt')) continue;
      lists[path.basename(args[at + 1])] = fs.readFileSync(
        args[at + 1],
        'utf8',
      );
    }
  };
  // Leaves the one video of the replay when it is asked for.
  const writesWhole = (args: readonly string[]) => {
    const out = args[args.length - 1];
    if (out.endsWith('whole.mp4')) fs.writeFileSync(out, 'one video');
  };
  const folders = () =>
    fs
      .readdirSync(path.join(root, 'uploads'))
      .filter((name) => !name.endsWith('.mp4'));
  const videos = () =>
    fs
      .readdirSync(path.join(root, 'uploads'))
      .filter((name) => name.endsWith('.mp4'));

  beforeEach(() => {
    vi.clearAllMocks();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-replay-'));
    recordings = path.join(root, 'recordings');
    fs.mkdirSync(recordings);
    fs.mkdirSync(path.join(root, 'uploads'));
    fs.writeFileSync(path.join(recordings, FILE), 'raw');
    lists = {};
    graph = '';
    holds = {};
    vi.mocked(stretchesOf).mockImplementation(async (file) =>
      (holds[path.basename(file)] ?? [[0, 90]]).map(([from, to]) => ({
        from,
        to,
      })),
    );
    vi.mocked(runFfmpeg).mockImplementation(async (args) => {
      listsIn(args);
      writesWhole(args);
    });
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    vi.stubEnv('LIVE_RECORDINGS_DIR', '');
    tx.liveStream.updateMany.mockResolvedValue({ count: 1 });
    prisma.liveStream.findUnique.mockResolvedValue(waiting());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe('hasRoom', () => {
    // A disk of 1000 blocks of 1 MB; 120 of them are always kept free. A
    // replay of 90 seconds takes 31.5 MB at most, in pieces and as one video.
    const diskWith = (bavail: number) =>
      vi
        .spyOn(fs.promises, 'statfs')
        .mockResolvedValue({ bavail, blocks: 1000, bsize: 1e6 } as fs.StatsFs);

    it.each([
      [151, false],
      [152, true],
    ])('for 90 seconds with %i MB free: %s', async (free, room) => {
      diskWith(free);
      await expect(maker.hasRoom(STREAM)).resolves.toBe(room);
    });

    it('is still there for a replay once nothing more is recorded', async () => {
      diskWith(1000 * RECORDING_FREE_DISK_SHARE - 1);
      await expect(maker.hasRoom(STREAM)).resolves.toBe(true);
    });

    it('counts what cannot be read as room: making it says what is wrong', async () => {
      vi.spyOn(fs.promises, 'statfs').mockRejectedValue(new Error('no disk'));
      await expect(maker.hasRoom(STREAM)).resolves.toBe(true);
      await expect(maker.hasRoom(undefined)).resolves.toBe(true);
    });
  });

  it('refuses a job with no broadcast', async () => {
    await expect(maker.make(undefined)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it.each([
    [null],
    [waiting({ recordingStatus: 'READY' })],
    [waiting({ recordingFile: null })],
  ])(
    'does nothing for a recording not waiting for its replay (%o)',
    async (row) => {
      prisma.liveStream.findUnique.mockResolvedValue(row);
      await maker.make(STREAM);
      expect(runFfmpeg).not.toHaveBeenCalled();
    },
  );

  it('refuses a file that is not the one asked of the recorder', async () => {
    prisma.liveStream.findUnique.mockResolvedValue(
      waiting({ recordingParts: [hostPart('../uploads/other.mp4')] }),
    );
    await expect(maker.make(STREAM)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(runFfmpeg).not.toHaveBeenCalled();
  });

  it("refuses a file that is not in the recorder's folder", async () => {
    fs.rmSync(path.join(recordings, FILE));
    await expect(maker.make(STREAM)).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("reads the recorder's folder named by LIVE_RECORDINGS_DIR", async () => {
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, FILE), 'raw');
    vi.stubEnv('LIVE_RECORDINGS_DIR', elsewhere);
    await maker.make(STREAM);
    expect(fs.existsSync(path.join(elsewhere, FILE))).toBe(false);
    expect(fs.existsSync(path.join(recordings, FILE))).toBe(true);
  });

  it('says whose the folder is while the replay is made, for one cut short', async () => {
    const marks = () =>
      folders().map((name) => {
        const mark = path.join(root, 'uploads', name, '.being-made');
        return fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8') : null;
      });
    const during: (string | null)[][] = [];
    vi.mocked(runFfmpeg).mockImplementation(async (args) => {
      listsIn(args);
      writesWhole(args);
      during.push(marks());
    });
    await maker.make(STREAM);
    expect(during).toEqual([[STREAM], [STREAM], [STREAM]]);
    // Saved: it is the replay's folder and nothing else.
    expect(marks()).toEqual([null]);
  });

  it("makes the stream and its cover, saves them as the host's and deletes the recorder's file", async () => {
    // Their camera came two seconds after the recorder listened.
    holds[FILE] = [[2, 62]];
    await maker.make(STREAM);

    const [folder] = folders();
    expect(folder).toMatch(/^[0-9a-f-]{36}$/);
    const out = path.join(root, 'uploads', folder);
    const playlist = path.join(out, 'master.m3u8');
    const [stream, whole, shot] = vi
      .mocked(runFfmpeg)
      .mock.calls.map((c) => c[0]);
    const list = stream[stream.indexOf('-i') + 1];
    const graphFile = stream[stream.indexOf('-/filter_complex') + 1];
    const told = composeArgs(
      {
        pictures: [{ list, fromMs: 0, shown: [{ fromMs: 0, toMs: 60_000 }] }],
        sounds: [],
      },
      [],
      60_000,
      { graphFile, outputDir: out, playlist },
    );
    expect(stream).toEqual(told.args);
    expect(graph).toBe(told.graph);
    // The same as one video beside the folder, with nothing encoded again.
    expect(whole.join(' ')).toContain(`-i ${playlist} -map 0 -c copy`);
    expect(fs.readFileSync(`${out}.mp4`, 'utf8')).toBe('one video');
    expect(fs.existsSync(path.join(out, 'whole.mp4'))).toBe(false);
    // Of the replay itself, a tenth into it.
    expect(shot).toEqual(
      expect.arrayContaining(['6', playlist, path.join(out, 'thumb.jpg')]),
    );
    expect(tx.liveStream.updateMany).toHaveBeenCalledWith({
      where: { id: STREAM, recordingStatus: 'PROCESSING', recordingFile: FILE },
      data: {
        recordingStatus: 'READY',
        replayUrl: `/uploads/${folder}/master.m3u8`,
        thumbnailUrl: `/uploads/${folder}/thumb.jpg`,
        recordingFile: null,
      },
    });
    expect(storedFiles.record).toHaveBeenCalledWith(
      [`/uploads/${folder}.mp4`],
      { profileId: 'host-1' },
      tx,
    );
    expect(fs.existsSync(path.join(recordings, FILE))).toBe(false);
    // What it wrote for the converter is gone too.
    expect(fs.existsSync(path.dirname(list))).toBe(false);
  });

  it('takes its cover from when the host is seen', async () => {
    fs.writeFileSync(path.join(recordings, SOUND), 'raw');
    prisma.liveStream.findUnique.mockResolvedValue(
      waiting({ recordingParts: [hostPart(FILE), hostPart(SOUND)] }),
    );
    holds[SOUND] = [[0, 100]];
    // Off for the first half minute, and again later.
    holds[FILE] = [
      [30, 32],
      [60, 78],
    ];
    await maker.make(STREAM);
    // Twenty seconds in all: a tenth is the end of the first two.
    expect(vi.mocked(runFfmpeg).mock.calls[2][0]).toContain('60');
  });

  it('refuses a recording that holds nothing of its host', async () => {
    holds[FILE] = [];
    await expect(maker.make(STREAM)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(folders()).toEqual([]);
    expect(fs.existsSync(path.join(recordings, FILE))).toBe(true);
  });

  it('encodes the replay small: CRF 26 with a ceiling, medium, AAC 96k, 4-second pieces', () => {
    const args = composeArgs({ pictures: [], sounds: [] }, [], 1000, {
      graphFile: 'graph.txt',
      outputDir: 'out',
      playlist: 'out/master.m3u8',
    }).args.join(' ');
    expect(args).toContain('-c:v libx264 -preset medium');
    expect(args).toContain('-crf 26 -maxrate 1200k -bufsize 2400k');
    expect(args).toContain('-b:a 96k');
    expect(args).toContain('-hls_time 4');
  });

  it('drops what it made when the recording no longer waits for it', async () => {
    tx.liveStream.updateMany.mockResolvedValue({ count: 0 });
    await maker.make(STREAM);
    expect(folders()).toEqual([]);
    expect(videos()).toEqual([]);
    expect(storedFiles.record).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(recordings, FILE))).toBe(true);
  });

  it("keeps the recorder's file for another try when the replay cannot be made", async () => {
    vi.mocked(runFfmpeg).mockRejectedValueOnce(new Error('ffmpeg died'));
    prisma.liveStream.findUnique.mockResolvedValue(
      waiting({ recordingDurationMs: null }),
    );
    await expect(maker.make(STREAM)).rejects.toThrow('ffmpeg died');
    expect(folders()).toEqual([]);
    expect(fs.existsSync(path.join(recordings, FILE))).toBe(true);
  });

  it('is saved all the same when the mark of its folder cannot be taken away', async () => {
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (target) => {
      if (String(target).endsWith('.being-made')) throw new Error('busy');
    });
    await maker.make(STREAM);
    expect(storedFiles.record).toHaveBeenCalledTimes(1);
    expect(folders()).toHaveLength(1);
  });

  it("goes on when the recorder's file cannot be deleted", async () => {
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (target) => {
      if (String(target).endsWith(FILE)) throw new Error('read-only');
    });
    await expect(maker.make(STREAM)).resolves.toBeUndefined();
  });

  it('goes on when a refused file cannot be cleaned either', async () => {
    tx.liveStream.updateMany.mockResolvedValue({ count: 0 });
    vi.spyOn(fs.promises, 'rm').mockRejectedValue('busy');
    await expect(maker.make(STREAM)).resolves.toBeUndefined();
  });

  it("goes on when the recorder's file cannot be deleted, whatever is thrown", async () => {
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (target) => {
      if (String(target).endsWith(FILE)) throw 'read-only';
    });
    await expect(maker.make(STREAM)).resolves.toBeUndefined();
  });

  describe('listOf', () => {
    const file = (
      name: string,
      zeroMs: number,
      ...shown: [number, number][]
    ) => ({
      file: name,
      zeroMs,
      shown: shown.map(([fromMs, toMs]) => ({ fromMs, toMs })),
    });

    it('has each file begin when it did, and cuts one still going on then', () => {
      expect(
        listOf([
          file('/a.webm', 1000, [1500, 4000], [6000, 9000]),
          file("/it's.webm", 12_000, [12_000, 20_000]),
          file('/c.webm', 18_000, [18_500, 30_000]),
        ]),
      ).toBe(
        [
          'ffconcat version 1.0',
          "file '/a.webm'",
          'duration 10.500',
          "file '/it'\\''s.webm'",
          'outpoint 6.500',
          'duration 6.500',
          "file '/c.webm'",
          '',
        ].join('\n'),
      );
    });
  });

  describe('composeArgs', () => {
    const source = (
      list: string,
      fromMs: number,
      ...shown: [number, number][]
    ): ReplaySource => ({
      list,
      fromMs,
      shown: shown.map(([from, to]) => ({ fromMs: from, toMs: to })),
    });
    const tile = (width: number) =>
      `scale=${width}:640:force_original_aspect_ratio=increase,crop=${width}:640,setsar=1`;
    const graphOf = ({ graph: told }: ReturnType<typeof composeArgs>) =>
      told.split(';\n');
    const host = {
      pictures: [source('h.txt', 0, [0, 40_000], [50_000, 100_000])],
      sounds: [source('hs.txt', 250, [250, 100_000])],
    };
    const compose = (
      guests: Parameters<typeof composeArgs>[1],
      of: Parameters<typeof composeArgs>[0] = host,
    ) =>
      composeArgs(of, guests, 100_000, {
        graphFile: 'graph.txt',
        outputDir: 'out',
        playlist: 'out/master.m3u8',
      });

    it('lays the host over black, only while their camera is on, and their sound at its moment', () => {
      const made = compose([]);
      const { args } = made;
      expect(graphOf(made)).toEqual([
        'color=c=black:s=720x1280:r=30:d=100.000,format=yuv420p,setsar=1[black]',
        '[0:v]setpts=PTS-STARTPTS+0.000/TB,scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=720:1280:(ow-iw)/2:(oh-ih)/2:eval=frame,setsar=1[h0]',
        "[black][h0]overlay=x=0:y=0:eof_action=pass:repeatlast=0:enable='gte(t,0.000)*lt(t,40.000)+gte(t,50.000)*lt(t,100.000)'[layer1]",
        '[layer1]format=yuv420p[v]',
        'anullsrc=r=48000:cl=stereo:d=100.000[silence]',
        '[1:a]asetpts=PTS-STARTPTS,aresample=48000:async=1,aformat=channel_layouts=stereo,adelay=250:all=1[a0]',
        '[silence][a0]amix=inputs=2:duration=first:normalize=0[a]',
      ]);
      expect(args.slice(0, 20)).toEqual(
        ['h.txt', 'hs.txt'].flatMap((list) => [
          '-threads',
          '1',
          '-reinit_filter',
          '0',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          list,
        ]),
      );
      expect(args.join(' ')).toContain(
        '-/filter_complex graph.txt -map [v] -map [a] -t 100.000 -c:v',
      );
    });

    it('shares the lower half among the guests on, each only while seen', () => {
      const graph = graphOf(
        compose([
          {
            pictures: [source('a.txt', 5000, [5000, 25_000])],
            sounds: [source('as.txt', 5000, [5000, 25_000])],
            stays: [{ offsetMs: 5000, durationMs: 20_000, column: 0 }],
          },
          {
            pictures: [source('b.txt', 11_000, [11_000, 14_000])],
            sounds: [],
            stays: [{ offsetMs: 10_000, durationMs: 5000, column: 1 }],
          },
        ]),
      );
      const all =
        'gte(t,5.000)*lt(t,10.000)+gte(t,10.000)*lt(t,15.000)+gte(t,15.000)*lt(t,25.000)';
      const alone = 'gte(t,5.000)*lt(t,10.000)+gte(t,15.000)*lt(t,25.000)';
      const both = 'gte(t,10.000)*lt(t,15.000)';
      const ana = 'gte(t,5.000)*lt(t,25.000)';
      expect(graph).toEqual(
        expect.arrayContaining([
          '[layer1]split=2[whole][half]',
          `[whole]drawbox=x=0:y=640:w=720:h=640:color=black:t=fill:enable='${all}'[alone]`,
          `[half]${tile(720)}[top]`,
          `[g0_0_0]${tile(720)}[tg0_0_0]`,
          `[alone][tg0_0_0]overlay=x=0:y=640:eof_action=pass:repeatlast=0:enable='(${alone})*(${ana})'[layer2]`,
          `[g0_0_1]${tile(360)}[tg0_0_1]`,
          `[layer2][tg0_0_1]overlay=x=0:y=640:eof_action=pass:repeatlast=0:enable='(${both})*(${ana})'[layer3]`,
          `[g1_0_0]${tile(360)}[tg1_0_0]`,
          `[layer3][tg1_0_0]overlay=x=360:y=640:eof_action=pass:repeatlast=0:enable='(${both})*(gte(t,11.000)*lt(t,14.000))'[layer4]`,
          `[layer4][top]overlay=x=0:y=0:eof_action=pass:repeatlast=0:enable='${all}'[layer5]`,
          '[silence][a0][a1]amix=inputs=3:duration=first:normalize=0[a]',
        ]),
      );
    });

    it('only hears a guest never seen, and the host keeps the whole screen', () => {
      const graph = graphOf(
        compose([
          {
            pictures: [],
            sounds: [source('as.txt', 5000, [5000, 25_000])],
            stays: [{ offsetMs: 5000, durationMs: 20_000, column: null }],
          },
        ]),
      ).join(';');
      expect(graph).not.toContain('split');
      expect(graph).not.toContain('drawbox');
      expect(graph).toContain('[silence][a0][a1]amix=inputs=3');
    });

    it('maps no sound when nobody had any', () => {
      const made = compose([], { ...host, sounds: [] });
      expect(made.graph).not.toContain('amix');
      expect(made.args).not.toContain('[a]');
    });
  });

  describe('guestPeriods', () => {
    const part = (
      offsetMs: number,
      durationMs: number,
      column: number | null,
    ) => ({ offsetMs, durationMs, column });

    it('has none while nobody is on, and a new one each time someone goes on or leaves', () => {
      expect(
        guestPeriods([
          part(3000, 4000, 1),
          part(1000, 3000, 0),
          part(9000, 1000, 0),
          // It holds nothing.
          part(20_000, 0, 0),
          // Only heard.
          part(1500, 9000, null),
        ]),
      ).toEqual([
        { fromMs: 1000, toMs: 3000, parts: [1] },
        // From the left, whoever went on first.
        { fromMs: 3000, toMs: 4000, parts: [1, 0] },
        { fromMs: 4000, toMs: 7000, parts: [0] },
        { fromMs: 9000, toMs: 10_000, parts: [2] },
      ]);
      expect(guestPeriods([])).toEqual([]);
    });
  });

  describe('placeInColumns', () => {
    const part = (offsetMs: number, durationMs: number, profileId: string) => ({
      offsetMs,
      durationMs,
      profileId,
    });

    it('gives guests on at once a column each, up to three', () => {
      expect(
        placeInColumns([
          part(0, 10_000, ANA),
          part(1000, 10_000, BEA),
          part(2000, 10_000, CAI),
        ]),
      ).toEqual([0, 1, 2]);
    });

    it('keeps a guest who comes back in the column they had, when it is free', () => {
      expect(
        placeInColumns([
          part(0, 5000, ANA),
          part(1000, 2000, BEA),
          // Both columns are free again; each takes their own back.
          part(8000, 1000, BEA),
          part(8000, 1000, ANA),
        ]),
      ).toEqual([0, 1, 1, 0]);
    });

    it('gives a guest whose column is taken the first one free', () => {
      expect(
        placeInColumns([
          part(0, 1000, ANA),
          part(2000, 10_000, BEA),
          // Ana's column 0 is taken by Cai meanwhile; Bea's is column 1.
          part(1500, 10_000, CAI),
          part(5000, 1000, ANA),
        ]),
      ).toEqual([0, 1, 0, 2]);
    });

    it('lets a fourth guest have the column of one who left', () => {
      expect(
        placeInColumns([
          part(0, 1000, ANA),
          part(0, 10_000, BEA),
          part(0, 10_000, CAI),
          part(2000, 1000, DAN),
        ]),
      ).toEqual([0, 1, 2, 0]);
    });

    it('leaves out a part that overlaps more guests than there are columns', () => {
      expect(
        placeInColumns([
          part(0, 10_000, ANA),
          part(0, 10_000, BEA),
          part(0, 10_000, CAI),
          part(500, 1000, DAN),
        ]),
      ).toEqual([0, 1, 2, null]);
    });
  });

  describe('with guests', () => {
    const recorded = (...parts: ReturnType<typeof hostPart>[]) => {
      for (const { file } of parts) {
        fs.writeFileSync(path.join(recordings, file), 'raw');
      }
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({ recordingParts: parts }),
      );
    };

    it('takes a camera turned on again as the same stay, and one who was away longer as another', async () => {
      const [first, sound, again, back] = [
        guestFile(ANA, 'V1'),
        guestFile(ANA, 'A1', 'ogg'),
        guestFile(ANA, 'V2'),
        guestFile(ANA, 'V3'),
      ];
      holds = {
        [FILE]: [[0, 100]],
        [first]: [[1, 5]],
        [sound]: [[0, 20]],
        [again]: [[0, 10]],
        [back]: [[0, 10]],
      };
      recorded(
        hostPart(FILE),
        guestPart(first, later(10_000), ANA),
        guestPart(sound, later(10_000), ANA),
        guestPart(again, later(20_000), ANA),
        guestPart(back, later(60_000), ANA),
      );

      await maker.make(STREAM);

      // On from their sound's start to its end, though not seen all of it.
      expect(graph).toContain(
        "drawbox=x=0:y=640:w=720:h=640:color=black:t=fill:enable='gte(t,10.000)*lt(t,30.000)+gte(t,60.000)*lt(t,70.000)'",
      );
      expect(lists['guest0-VIDEO.webm.txt']).toBe(
        [
          'ffconcat version 1.0',
          `file '${path.join(recordings, first)}'`,
          'duration 9.000',
          `file '${path.join(recordings, again)}'`,
          'duration 40.000',
          `file '${path.join(recordings, back)}'`,
          '',
        ].join('\n'),
      );
      // However many times a guest comes, their pictures are read once.
      expect(Object.keys(lists).sort()).toEqual([
        'guest0-AUDIO.ogg.txt',
        'guest0-VIDEO.webm.txt',
        'host-VIDEO.webm.txt',
      ]);
      expect(fs.readdirSync(recordings)).toEqual([]);
    });

    it('gives a long silence as a sound, in a file that goes on and between two', async () => {
      const again = SOUND.replace('A1', 'A2');
      holds = {
        [SOUND]: [
          [2, 10],
          [15, 20],
          [1500, 1510],
        ],
        [again]: [[0, 8]],
      };
      recorded(
        hostPart(FILE),
        hostPart(SOUND),
        hostPart(again, later(1600_000)),
      );
      await maker.make(STREAM);

      const work = path.dirname(lists['host-AUDIO.ogg.txt'].split("'")[1]);
      const silence = path.join(work, 'silence.ogg');
      const laid = (lasts: string) => [
        `file '${silence}'`,
        `outpoint ${lasts}`,
        `duration ${lasts}`,
      ];
      expect(lists['host-AUDIO.ogg.txt'].split('\n')).toEqual([
        'ffconcat version 1.0',
        `file '${path.join(work, 'host-0.ogg')}'`,
        'duration 18.000',
        ...laid('600.000'),
        ...laid('600.000'),
        ...laid('280.000'),
        `file '${path.join(work, 'host-1.ogg')}'`,
        'duration 10.000',
        ...laid('90.000'),
        `file '${path.join(recordings, again)}'`,
        '',
      ]);
      // Cut with nothing encoded again, from a moment before it is heard.
      const cuts = vi
        .mocked(runFfmpeg)
        .mock.calls.map(([args]) => args.join(' '))
        .filter((args) => args.includes('.ogg') && args.includes('-c copy'));
      expect(cuts).toEqual([
        `-y -seek_timestamp 1 -ss 1.995 -i ${path.join(recordings, SOUND)} -t 18.005 -c copy -page_duration 20000 ${path.join(work, 'host-0.ogg')}`,
        `-y -seek_timestamp 1 -ss 1499.995 -i ${path.join(recordings, SOUND)} -t 10.005 -c copy -page_duration 20000 ${path.join(work, 'host-1.ogg')}`,
      ]);
    });

    it('goes on while the host is there, silent and with no camera, as others talk', async () => {
      const guest = guestFile(ANA, 'A1', 'ogg');
      holds = { [FILE]: [[0, 40]], [guest]: [[0, 80]] };
      recorded(
        { ...hostPart(FILE), endedAt: later(60_000) },
        guestPart(guest, AT, ANA),
      );
      await maker.make(STREAM);
      expect(graph).toContain('d=60.000');

      // With nothing more from anyone, it does not go on black.
      fs.writeFileSync(path.join(recordings, FILE), 'raw');
      fs.writeFileSync(path.join(recordings, guest), 'raw');
      holds[guest] = [[0, 50]];
      await maker.make(STREAM);
      expect(graph).toContain('d=50.000');
    });

    it.each([
      ['is damaged', new RefusedFileError('Invalid data'), false],
      ['no try could read', new Error('killed'), true],
    ])(
      'is made without a file that %s, which is kept',
      async (_label, error, lastTry) => {
        const guest = guestFile(ANA, 'V1');
        recorded(hostPart(FILE), guestPart(guest, later(1000), ANA));
        vi.mocked(stretchesOf).mockImplementation(async (file) => {
          if (file.endsWith(guest)) throw error;
          return [{ from: 0, to: 90 }];
        });
        if (lastTry) {
          // It may be read the next time.
          await expect(maker.make(STREAM)).rejects.toThrow('killed');
          expect(runFfmpeg).not.toHaveBeenCalled();
        }
        await maker.make(STREAM, { lastTry });
        expect(graph).not.toContain('drawbox');
        expect(fs.readdirSync(recordings)).toEqual([guest]);
      },
    );

    it('has in order what is heard in a silence of another file', async () => {
      const other = SOUND.replace('A1', 'A2');
      holds = {
        [SOUND]: [
          [0, 10],
          [100, 110],
        ],
        [other]: [[0, 10]],
      };
      recorded(hostPart(FILE), hostPart(SOUND), hostPart(other, later(50_000)));
      await maker.make(STREAM);
      const list = lists['host-AUDIO.ogg.txt'];
      expect(list).not.toContain('-50.000');
      expect(list.match(/(?<=\/|\\)[^/\\']+(?=')/g)).toEqual([
        'host-0.ogg',
        'silence.ogg',
        other,
        'silence.ogg',
        'host-1.ogg',
      ]);
    });

    it('has the first twenty guests, and keeps the files of the others', async () => {
      const guests = Array.from(
        { length: 22 },
        (_, n) => `${String(n).padStart(8, '0')}-2222-4333-8444-555555555555`,
      );
      const files = guests.map((guest) => guestFile(guest, 'V1'));
      for (const file of files) holds[file] = [[0, 2]];
      recorded(
        hostPart(FILE),
        ...guests.map((guest, n) =>
          guestPart(files[n], later(n * 3000), guest),
        ),
      );
      await maker.make(STREAM);
      expect(Object.keys(lists)).toHaveLength(21);
      expect(fs.readdirSync(recordings)).toEqual(files.slice(20));
    });

    it('begins with the first thing recorded and ends with the last of the host', async () => {
      const guest = guestFile(ANA, 'A1', 'ogg');
      holds = { [FILE]: [[3, 40]], [guest]: [[0, 90]] };
      recorded(hostPart(FILE), guestPart(guest, later(1000), ANA));
      await maker.make(STREAM);
      expect(graph).toContain('d=39.000');
      expect(graph).toContain('setpts=PTS-STARTPTS+2.000/TB');
    });

    it('reads pictures sent in another format apart', async () => {
      const other = `live-${STREAM}-host-TR_V2-1.mp4`;
      holds = { [FILE]: [[0, 10]], [other]: [[0, 10]] };
      recorded(hostPart(FILE), hostPart(other, later(20_000)));
      await maker.make(STREAM);
      expect(Object.keys(lists).sort()).toEqual([
        'host-VIDEO.mp4.txt',
        'host-VIDEO.webm.txt',
      ]);
    });

    it('passes over short pauses when there are more than the converter takes', async () => {
      holds[FILE] = Array.from({ length: 1000 }, (_, n) => [n * 4, n * 4 + 2]);
      recorded(hostPart(FILE));
      await maker.make(STREAM);
      expect(graph).toContain("enable='gte(t,0.000)*lt(t,3998.000)'");
    });

    it('takes no file with another name, and none of another broadcast', async () => {
      const strange = [
        `live-${STREAM}-cohost-x.mp4`,
        `live-other-guest-${ANA}-TR_V1-1.webm`,
      ];
      recorded(
        hostPart(FILE),
        ...strange.map((file) => guestPart(file, later(1), ANA)),
      );
      // One that is not there is left out too.
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({
          recordingParts: [
            hostPart(FILE),
            ...strange.map((file) => guestPart(file, later(1), ANA)),
            guestPart(guestFile(CAI, 'V1'), later(1), CAI),
          ],
        }),
      );
      await maker.make(STREAM);
      expect(Object.keys(lists)).toEqual(['host-VIDEO.webm.txt']);
      expect(fs.readdirSync(recordings).sort()).toEqual(strange.sort());
    });

    it('makes the replay without a guest whose files hold nothing, which are deleted too', async () => {
      const guest = guestFile(ANA, 'V1');
      holds[guest] = [];
      recorded(hostPart(FILE), guestPart(guest, later(1000), ANA));
      await maker.make(STREAM);
      expect(graph).not.toContain('drawbox');
      expect(fs.readdirSync(recordings)).toEqual([]);
    });

    it('leaves out of the replay a guest who finds no column, and keeps their files', async () => {
      const guests = [ANA, BEA, CAI, DAN];
      const files = guests.map((guest) => guestFile(guest, 'V1'));
      recorded(
        hostPart(FILE),
        ...guests.map((guest, n) => guestPart(files[n], later(n), guest)),
      );
      await maker.make(STREAM);
      const read = Object.values(lists).join('');
      expect(read).toContain(files[2]);
      expect(read).not.toContain(files[3]);
      expect(fs.readdirSync(recordings)).toEqual([files[3]]);
    });
  });

  describe('markFailed', () => {
    it('marks a recording waiting for its replay as failed', async () => {
      await maker.markFailed(STREAM);
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
        where: { id: STREAM, recordingStatus: 'PROCESSING' },
        data: { recordingStatus: 'FAILED' },
      });
    });

    it('does nothing without a broadcast', async () => {
      await maker.markFailed(undefined);
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });
  });
});
