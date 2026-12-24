import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ffprobe, runFfmpeg } from '../../common/media/ffmpeg-runner.js';
import { RECORDING_FREE_DISK_SHARE } from '../../live/recording/live-recording.constants.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StoredFilesService } from '../services/stored-files.service.js';
import {
  composeArgs,
  guestPeriods,
  LiveReplayMaker,
  placeInColumns,
  replayArgs,
} from './live-replay.maker.js';

vi.mock('../../common/media/ffmpeg-runner.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../common/media/ffmpeg-runner.js')
    >();
  return {
    ...actual,
    ffprobe: vi.fn(async () => ({
      format: { duration: '100' },
      streams: [
        { codec_type: 'video', width: 720, height: 1280, duration: '100' },
      ],
    })),
    runFfmpeg: vi.fn(async () => undefined),
  };
});

const STREAM = '11111111-2222-4333-8444-555555555555';
const FILE = `live-${STREAM}-host.mp4`;
const CO1 = `live-${STREAM}-cohost-1.mp4`;
const ANA = 'aaaaaaaa-2222-4333-8444-555555555555';
const BEA = 'bbbbbbbb-2222-4333-8444-555555555555';
const CAI = 'cccccccc-2222-4333-8444-555555555555';
const DAN = 'dddddddd-2222-4333-8444-555555555555';
const guestFile = (profileId: string, n: number) =>
  `live-${STREAM}-guest-${profileId}-${n}.mp4`;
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
  const waiting = (over: Record<string, unknown> = {}) => ({
    id: STREAM,
    hostId: 'host-1',
    recordingStatus: 'PROCESSING',
    recordingFile: FILE,
    recordingDurationMs: 90_000,
    recordingParts: [{ role: 'HOST', file: FILE, startedAt: AT }],
    ...over,
  });
  const coHostPart = (
    file: string,
    startedAt: Date,
    profileId: string | null = null,
    durationMs: number | null = null,
  ) => ({
    role: 'COHOST',
    file,
    startedAt,
    durationMs,
    profileId,
  });
  const folders = () =>
    fs.readdirSync(path.join(root, 'uploads')).filter((name) => name);

  beforeEach(() => {
    vi.clearAllMocks();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-replay-'));
    recordings = path.join(root, 'recordings');
    fs.mkdirSync(recordings);
    fs.mkdirSync(path.join(root, 'uploads'));
    fs.writeFileSync(path.join(recordings, FILE), 'raw');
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
    // A disk of 1000 blocks of 1 MB; 30 of them are always kept free. A
    // replay of 90 seconds takes 15.75 MB at most.
    const diskWith = (bavail: number) =>
      vi
        .spyOn(fs.promises, 'statfs')
        .mockResolvedValue({ bavail, blocks: 1000, bsize: 1e6 } as fs.StatsFs);

    it.each([
      [45, false],
      [46, true],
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
      waiting({ recordingFile: '../uploads/other.mp4' }),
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

  it("makes the picture and the stream, saves them as the host's and deletes the recorder's file", async () => {
    await maker.make(STREAM);

    const [folder] = folders();
    expect(folder).toMatch(/^[0-9a-f-]{36}$/);
    const [shot, stream] = vi.mocked(runFfmpeg).mock.calls.map((c) => c[0]);
    expect(shot).toContain(path.join(root, 'uploads', folder, 'thumb.jpg'));
    expect(stream).toEqual(
      replayArgs(
        path.join(recordings, FILE),
        path.join(root, 'uploads', folder),
        path.join(root, 'uploads', folder, 'master.m3u8'),
      ),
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
  });

  it('encodes the replay small: CRF 26 with a ceiling, medium, AAC 96k, 4-second pieces', () => {
    const args = replayArgs('in.mp4', 'out', 'out/master.m3u8').join(' ');
    expect(args).toContain('-c:v libx264 -preset medium');
    expect(args).toContain('-crf 26 -maxrate 1200k -bufsize 2400k');
    expect(args).toContain('-b:a 96k');
    expect(args).toContain('-hls_time 4');
  });

  it('drops what it made when the recording no longer waits for it', async () => {
    tx.liveStream.updateMany.mockResolvedValue({ count: 0 });
    await maker.make(STREAM);
    expect(folders()).toEqual([]);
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

  describe('with guests', () => {
    const tile = (width: number) =>
      `scale=${width}:640:force_original_aspect_ratio=increase,crop=${width}:640,setsar=1`;
    // The host's picture, whole and as the upper half, with the moments when
    // the screen is shared.
    const hostLayers = (shared: string) => [
      '[0:v]setpts=PTS-STARTPTS,fps=30,split=2[whole][half]',
      `[whole]scale=w=720:h=1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,drawbox=x=0:y=640:w=720:h=640:color=black:t=fill:enable='${shared}'[layer0]`,
      `[half]${tile(720)}[top]`,
    ];
    // One guest's tile over the layer below, in its moments.
    const guestTile = (
      layer: number,
      view: string,
      width: number,
      x: number,
      when: string,
    ) => [
      `[g${view}]${tile(width)}[t${view}]`,
      `[layer${layer}][t${view}]overlay=x=${x}:y=640:eof_action=pass:repeatlast=0:enable='${when}'[layer${layer + 1}]`,
    ];
    const lastLayer = (layer: number, shared: string) =>
      `[layer${layer}][top]overlay=x=0:y=0:shortest=1:enable='${shared}',format=yuv420p[v]`;
    const encoding = (out: string) => [
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-profile:v',
      'main',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '26',
      '-maxrate',
      '1200k',
      '-bufsize',
      '2400k',
      '-g',
      '60',
      '-keyint_min',
      '60',
      '-sc_threshold',
      '0',
      '-threads',
      '2',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-ar',
      '48000',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      path.join(out, '720p_%03d.ts'),
      path.join(out, 'master.m3u8'),
    ];
    const graphOf = (args: string[]) =>
      args[args.indexOf('-filter_complex') + 1];

    it('has the host fill the screen while alone, and share it with each guest only while they are on, mixing every sound', () => {
      const shared = 'gte(t,5.000)*lt(t,25.000)+gte(t,61.250)*lt(t,71.250)';
      expect(
        composeArgs(
          { file: 'host.mp4', audio: true },
          [
            {
              file: 'co1.mp4',
              audio: true,
              offsetMs: 5000,
              durationMs: 20_000,
              column: 0,
            },
            {
              file: 'co2.mp4',
              audio: false,
              offsetMs: 61_250,
              durationMs: 10_000,
              column: 0,
            },
          ],
          'out',
          path.join('out', 'master.m3u8'),
        ),
      ).toEqual([
        '-threads',
        '1',
        '-i',
        'host.mp4',
        '-threads',
        '1',
        '-i',
        'co1.mp4',
        '-threads',
        '1',
        '-i',
        'co2.mp4',
        '-y',
        '-filter_complex_threads',
        '2',
        '-filter_complex',
        [
          ...hostLayers(shared),
          '[1:v]setpts=PTS-STARTPTS+5.000/TB,fps=30,split=1[g1_0]',
          ...guestTile(0, '1_0', 720, 0, 'gte(t,5.000)*lt(t,25.000)'),
          '[1:a]aresample=48000,asetpts=PTS-STARTPTS,adelay=5000:all=1[a1]',
          '[2:v]setpts=PTS-STARTPTS+61.250/TB,fps=30,split=1[g2_0]',
          ...guestTile(1, '2_0', 720, 0, 'gte(t,61.250)*lt(t,71.250)'),
          lastLayer(2, shared),
          '[0:a]aresample=48000,asetpts=PTS-STARTPTS[a0]',
          '[a0][a1]amix=inputs=2:duration=first:normalize=0[a]',
        ].join(';'),
        '-map',
        '[v]',
        '-map',
        '[a]',
        '-shortest',
        ...encoding('out'),
      ]);
    });

    it('shares the lower half among the guests on at each moment, wider for each as others leave', () => {
      const graph = graphOf(
        composeArgs(
          { file: 'host.mp4', audio: true },
          [
            {
              file: 'a1.mp4',
              audio: true,
              offsetMs: 1000,
              durationMs: 4000,
              column: 0,
            },
            {
              file: 'b1.mp4',
              audio: true,
              offsetMs: 2000,
              durationMs: null,
              column: 1,
            },
          ],
          'out',
          'out/master.m3u8',
        ),
      );
      const [alone, both, other] = [
        'gte(t,1.000)*lt(t,2.000)',
        'gte(t,2.000)*lt(t,5.000)',
        // Of unknown length: to the end of the replay.
        'gte(t,5.000)',
      ];
      const shared = [alone, both, other].join('+');
      expect(graph.split(';')).toEqual([
        ...hostLayers(shared),
        '[1:v]setpts=PTS-STARTPTS+1.000/TB,fps=30,split=2[g1_0][g1_1]',
        ...guestTile(0, '1_0', 720, 0, alone),
        ...guestTile(1, '1_1', 360, 0, both),
        '[1:a]aresample=48000,asetpts=PTS-STARTPTS,adelay=1000:all=1[a1]',
        '[2:v]setpts=PTS-STARTPTS+2.000/TB,fps=30,split=2[g2_0][g2_1]',
        ...guestTile(2, '2_0', 360, 360, both),
        ...guestTile(3, '2_1', 720, 0, other),
        '[2:a]aresample=48000,asetpts=PTS-STARTPTS,adelay=2000:all=1[a2]',
        lastLayer(4, shared),
        '[0:a]aresample=48000,asetpts=PTS-STARTPTS[a0]',
        '[a0][a1][a2]amix=inputs=3:duration=first:normalize=0[a]',
      ]);
    });

    describe('guestPeriods', () => {
      const part = (
        offsetMs: number,
        durationMs: number | null,
        column: number,
      ) => ({ offsetMs, durationMs, column });

      it('has none while nobody is on, and a new one each time someone goes on or leaves', () => {
        expect(
          guestPeriods([
            part(3000, 4000, 1),
            part(1000, 3000, 0),
            part(9000, 1000, 0),
            // It holds nothing.
            part(20_000, 0, 0),
          ]),
        ).toEqual([
          { fromMs: 1000, toMs: 3000, parts: [1] },
          // From the left, whoever went on first.
          { fromMs: 3000, toMs: 4000, parts: [1, 0] },
          { fromMs: 4000, toMs: 7000, parts: [0] },
          { fromMs: 9000, toMs: 10_000, parts: [2] },
        ]);
      });

      it('goes on to the end with a guest whose length is not known', () => {
        expect(guestPeriods([part(0, null, 0), part(500, 500, 1)])).toEqual([
          { fromMs: 0, toMs: 500, parts: [0] },
          { fromMs: 500, toMs: 1000, parts: [0, 1] },
          { fromMs: 1000, toMs: null, parts: [0] },
        ]);
        expect(guestPeriods([])).toEqual([]);
      });
    });

    it('leaves the host the whole screen when a guest’s recording holds nothing', () => {
      const graph = graphOf(
        composeArgs(
          { file: 'host.mp4', audio: false },
          [
            {
              file: 'a1.mp4',
              audio: false,
              offsetMs: 0,
              durationMs: 0,
              column: 0,
            },
          ],
          'out',
          'out/master.m3u8',
        ),
      );
      expect(graph.split(';')).toEqual([...hostLayers('0'), lastLayer(0, '0')]);
    });

    it('puts silence in place of a host with no sound', () => {
      const graph = graphOf(
        composeArgs(
          { file: 'host.mp4', audio: false },
          [
            {
              file: 'co1.mp4',
              audio: true,
              offsetMs: 0,
              durationMs: null,
              column: 0,
            },
          ],
          'out',
          'out/master.m3u8',
        ),
      );
      expect(graph).toContain('anullsrc=r=48000:cl=stereo[a0]');
      expect(graph).toContain(
        '[a0][a1]amix=inputs=2:duration=first:normalize=0[a]',
      );
    });

    it('maps no sound when nobody had any', () => {
      const args = composeArgs(
        { file: 'host.mp4', audio: false },
        [
          {
            file: 'co1.mp4',
            audio: false,
            offsetMs: 0,
            durationMs: null,
            column: 0,
          },
        ],
        'out',
        'out/master.m3u8',
      );
      expect(graphOf(args)).not.toContain('amix');
      expect(args).not.toContain('[a]');
    });

    describe('placeInColumns', () => {
      const part = (
        offsetMs: number,
        durationMs: number | null,
        profileId: string | null,
      ) => ({ offsetMs, durationMs, profileId });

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

      it('takes a part of unknown length to last to the end, and parts of nobody named as one guest', () => {
        expect(
          placeInColumns([part(0, null, null), part(9_000_000, 1000, null)], 2),
        ).toEqual([0, 1]);
      });
    });

    it("composes the guests' parts in the recorder's folder in their columns, and deletes every file", async () => {
      for (const file of [
        guestFile(ANA, 1),
        guestFile(BEA, 1),
        guestFile(ANA, 2),
        CO1,
      ]) {
        fs.writeFileSync(path.join(recordings, file), 'raw');
      }
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({
          recordingParts: [
            // Begun a moment before the host's: placed at the start.
            coHostPart(guestFile(ANA, 1), later(-300), ANA, 10_000),
            { role: 'HOST', file: FILE, startedAt: AT },
            coHostPart(guestFile(BEA, 1), later(5000), BEA, 60_000),
            // Ana again while Bea is still on: back in her own column.
            coHostPart(guestFile(ANA, 2), later(20_000), ANA, null),
            // A part of the old co-host, named before guests were.
            coHostPart(CO1, later(70_000), null, null),
            // Not missing from the folder only: never a name of another.
            coHostPart(`live-${STREAM}-cohost-x.mp4`, later(1)),
            coHostPart(`live-other-guest-${ANA}-1.mp4`, later(1), ANA),
            coHostPart(guestFile(CAI, 1), later(1), CAI),
          ],
        }),
      );
      vi.mocked(ffprobe)
        .mockResolvedValueOnce({
          format: { duration: '100' },
          streams: [
            { codec_type: 'video', width: 720, height: 1280 },
            { codec_type: 'audio' },
          ],
        })
        .mockResolvedValueOnce({
          streams: [{ codec_type: 'video' }, { codec_type: 'audio' }],
        })
        .mockResolvedValueOnce({ streams: [{ codec_type: 'video' }] })
        // Its length read from the file, as the recorder did not say.
        .mockResolvedValueOnce({
          format: { duration: '4.5' },
          streams: [{ codec_type: 'video' }],
        })
        .mockResolvedValueOnce({
          format: {},
          streams: [{ codec_type: 'video' }],
        });

      await maker.make(STREAM);

      const [folder] = folders();
      const out = path.join(root, 'uploads', folder);
      expect(vi.mocked(runFfmpeg).mock.calls[1][0]).toEqual(
        composeArgs(
          { file: path.join(recordings, FILE), audio: true },
          [
            {
              file: path.join(recordings, guestFile(ANA, 1)),
              audio: true,
              offsetMs: 0,
              durationMs: 10_000,
              column: 0,
            },
            {
              file: path.join(recordings, guestFile(BEA, 1)),
              audio: false,
              offsetMs: 5000,
              durationMs: 60_000,
              column: 1,
            },
            {
              file: path.join(recordings, guestFile(ANA, 2)),
              audio: false,
              offsetMs: 20_000,
              durationMs: 4500,
              column: 0,
            },
            {
              file: path.join(recordings, CO1),
              audio: false,
              offsetMs: 70_000,
              durationMs: null,
              // Ana's second part was over by then (4.5 s, read from it).
              column: 0,
            },
          ],
          out,
          path.join(out, 'master.m3u8'),
        ),
      );
      expect(fs.readdirSync(recordings)).toEqual([]);
    });

    it('keeps only the sound of a guest whose recording has no picture, which takes no place on the screen', async () => {
      const guests = [ANA, BEA, CAI];
      const files = guests.map((guest) => guestFile(guest, 1));
      for (const file of files) {
        fs.writeFileSync(path.join(recordings, file), 'raw');
      }
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({
          recordingParts: [
            { role: 'HOST', file: FILE, startedAt: AT },
            ...guests.map((guest, n) =>
              coHostPart(files[n], later(1000), guest, 5000),
            ),
          ],
        }),
      );
      const video = { codec_type: 'video', width: 720, height: 1280 };
      const audio = { codec_type: 'audio' };
      vi.mocked(ffprobe)
        .mockResolvedValueOnce({
          format: { duration: '100' },
          streams: [video, audio],
        })
        .mockResolvedValueOnce({ streams: [audio] })
        // Neither picture nor sound.
        .mockResolvedValueOnce({ streams: [] })
        .mockResolvedValueOnce({ streams: [video, audio] });

      await maker.make(STREAM);

      const args = vi.mocked(runFfmpeg).mock.calls[1][0];
      const graph = graphOf([...args]);
      // Ana's picture is never asked for; Cai has the whole lower half.
      expect(graph).not.toContain('[1:v]');
      expect(graph).toContain('[1:a]');
      expect(graph).toContain(tile(720));
      expect(graph).not.toContain(tile(360));
      expect(graph).toContain('[a0][a1][a2]amix=inputs=3');
      expect(args).not.toContain(path.join(recordings, files[1]));
      expect(fs.readdirSync(recordings)).toEqual([]);
    });

    it("makes a host's replay when no guest's recording holds anything", async () => {
      fs.writeFileSync(path.join(recordings, CO1), 'raw');
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({
          recordingParts: [
            { role: 'HOST', file: FILE, startedAt: AT },
            coHostPart(CO1, later(1000)),
          ],
        }),
      );
      vi.mocked(ffprobe)
        .mockResolvedValueOnce({
          format: { duration: '100' },
          streams: [{ codec_type: 'video', width: 720, height: 1280 }],
        })
        .mockResolvedValueOnce({});

      await maker.make(STREAM);

      expect(vi.mocked(runFfmpeg).mock.calls[1][0]).toContain('-vf');
      expect(fs.readdirSync(recordings)).toEqual([]);
    });

    it('leaves out of the replay a part that finds no column, and keeps its file', async () => {
      const guests = [ANA, BEA, CAI, DAN];
      const files = guests.map((guest) => guestFile(guest, 1));
      for (const file of files) {
        fs.writeFileSync(path.join(recordings, file), 'raw');
      }
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({
          recordingParts: [
            { role: 'HOST', file: FILE, startedAt: AT },
            ...guests.map((guest, n) =>
              coHostPart(files[n], later(n), guest, 60_000),
            ),
          ],
        }),
      );

      await maker.make(STREAM);

      const args = vi.mocked(runFfmpeg).mock.calls[1][0];
      expect(args).toContain(path.join(recordings, files[2]));
      expect(args).not.toContain(path.join(recordings, files[3]));
      // The others are deleted; the one left out is kept.
      expect(fs.readdirSync(recordings)).toEqual([files[3]]);
    });

    it("makes a host's replay when the host's part is not known", async () => {
      fs.writeFileSync(path.join(recordings, CO1), 'raw');
      prisma.liveStream.findUnique.mockResolvedValue(
        waiting({ recordingParts: [coHostPart(CO1, AT)] }),
      );
      await maker.make(STREAM);
      expect(vi.mocked(runFfmpeg).mock.calls[1][0]).toContain('-vf');
      expect(fs.readdirSync(recordings)).toEqual([CO1]);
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
