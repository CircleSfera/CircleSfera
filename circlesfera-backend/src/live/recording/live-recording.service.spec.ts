import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  EgressStatus,
  EncodingOptionsPreset,
  ServerError,
  type StartEgressRequest,
  TrackSource,
} from 'livekit-server-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { LiveReplaysService } from '../../uploads/services/live-replays.service.js';
import { LiveMediaServer } from '../live-media-server.service.js';
import {
  LiveRoomsService,
  RECENT_BLOCK_MS,
  REMOVAL_AGAIN_MS,
} from '../live-rooms.service.js';
import {
  PERSON_PARTS_MAX,
  TRACK_TRIES_MAX,
} from './live-recording.constants.js';
import { LiveRecordingService } from './live-recording.service.js';
import { LiveRecordingCheckService } from './live-recording-check.service.js';

const sdk = vi.hoisted(() => ({
  listRooms: vi.fn(),
  listParticipants: vi.fn(),
  deleteRoom: vi.fn(),
  removeParticipant: vi.fn(),
  updateParticipant: vi.fn(),
  startEgress: vi.fn(),
  stopEgress: vi.fn(),
  listEgress: vi.fn(),
  hosts: [] as string[],
}));

vi.mock('livekit-server-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('livekit-server-sdk')>();
  return {
    ...actual,
    EgressClient: vi.fn(function (this: object, host: string) {
      sdk.hosts.push(host);
      Object.assign(this, {
        startEgress: sdk.startEgress,
        stopEgress: sdk.stopEgress,
        listEgress: sdk.listEgress,
      });
    }),
    RoomServiceClient: vi.fn(function (this: object) {
      Object.assign(this, {
        listRooms: sdk.listRooms,
        listParticipants: sdk.listParticipants,
        deleteRoom: sdk.deleteRoom,
        removeParticipant: sdk.removeParticipant,
        updateParticipant: sdk.updateParticipant,
      });
    }),
  };
});

const NOW = new Date('2026-10-27T12:00:00Z');
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000);
// The names asked of the recorder, and what it writes.
const HOST_PART = 'live-s1-host-TR_V1-1';
const HOST_FILE = `${HOST_PART}.webm`;
const CO_PART = 'live-s1-guest-co-1-TR_G1-1';
const CO_FILE = `${CO_PART}.webm`;

type Mock = ReturnType<typeof vi.fn>;

// A job as the recorder tells of it.
const job = (egressId: string, over: object = {}) => ({
  egressId,
  request: { case: undefined },
  fileResults: [],
  ...over,
});

describe('LiveRecordingService', () => {
  let settings: Record<string, string | undefined>;
  let prisma: {
    liveStream: {
      findUnique: Mock;
      findFirst: Mock;
      findMany: Mock;
      update: Mock;
      updateMany: Mock;
      count: Mock;
    };
    liveRecordingPart: {
      count: Mock;
      create: Mock;
      findMany: Mock;
      updateMany: Mock;
    };
    profile: { findUnique: Mock };
    block: { findFirst: Mock; findMany: Mock };
    user: { findMany: Mock };
    liveGuest: { findMany: Mock };
  };
  // A Profile, and the host of a broadcast, that may be seen.
  const shown = {
    isAccountBanned: false,
    suspendedUntil: null,
    user: { isActive: true, deactivatedAt: null },
  };
  // What the parts table answers: the jobs held by parts being recorded,
  // and every part of the broadcast when its recording may be finished.
  let held: { egressId: string | null }[];
  let stored: Record<string, unknown>[];
  // What there is already of the person whose camera or microphone it is.
  let own: { trackId: string; status: string }[];
  // What still runs of broadcasts that count as not recorded.
  let lost: Record<string, unknown>[];
  // The parts that ended a moment ago and may have left something behind.
  let ended: { streamId: string; status: string; file: string }[];
  let service: LiveRecordingService;
  let liveRooms: LiveRoomsService;
  let checks: LiveRecordingCheckService;
  let recordings: string;
  const raw = (file: string) => path.join(recordings, file);
  let replays: { enqueue: Mock; recover: Mock };
  // The share of the recordings' disk that is free, out of 100.
  const diskWith = (bavail: number) =>
    vi
      .spyOn(fs.promises, 'statfs')
      .mockResolvedValue({ bavail, blocks: 100 } as fs.StatsFs);
  const warnings = () => vi.spyOn(Logger.prototype, 'warn');

  beforeEach(() => {
    vi.clearAllMocks();
    recordings = fs.mkdtempSync(path.join(os.tmpdir(), 'live-recording-'));
    vi.stubEnv('LIVE_RECORDINGS_DIR', recordings);
    sdk.hosts.length = 0;
    held = [];
    stored = [];
    own = [];
    lost = [];
    ended = [];
    settings = {
      LIVE_RECORDING_ENABLED: 'true',
      LIVEKIT_URL: 'wss://live.example.com',
      LIVEKIT_API_KEY: 'key',
      LIVEKIT_API_SECRET: 'secret',
    };
    prisma = {
      liveStream: {
        findUnique: vi.fn(),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
        update: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 1 })),
        count: vi.fn(async () => 0),
      },
      liveRecordingPart: {
        count: vi.fn(async () => 0),
        create: vi.fn(async (args: { data: { file: string } }) => ({
          id: 'P_NEW',
          file: args.data.file,
        })),
        findMany: vi.fn(
          async (args: {
            where: { OR?: object[] };
            select: { role?: boolean; trackId?: boolean; stream?: object };
          }) => {
            if (args.where.OR) return ended;
            if (args.select.stream) return lost;
            if (args.select.trackId) return own;
            return args.select.role ? stored : held;
          },
        ),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      profile: { findUnique: vi.fn(async () => shown) },
      block: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
      },
      user: { findMany: vi.fn(async () => []) },
      liveGuest: { findMany: vi.fn(async () => []) },
    };
    sdk.listParticipants.mockResolvedValue([]);
    sdk.startEgress.mockResolvedValue({ egressId: 'EG_1' });
    sdk.stopEgress.mockResolvedValue({});
    sdk.listEgress.mockResolvedValue([]);
    replays = {
      enqueue: vi.fn(async () => undefined),
      recover: vi.fn(async () => 'waiting'),
    };
    diskWith(50);
    const config = {
      get: (key: string) => settings[key],
    } as unknown as ConfigService;
    const db = prisma as unknown as PrismaService;
    const server = new LiveMediaServer(config);
    liveRooms = new LiveRoomsService(server, db);
    service = new LiveRecordingService(server, db, config);
    checks = new LiveRecordingCheckService(
      server,
      service,
      db,
      replays as unknown as LiveReplaysService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(recordings, { recursive: true, force: true });
  });

  describe('diskNearlyFull', () => {
    it.each([
      [16, true],
      [17, false],
    ])('with %i of 100 blocks free: %s', async (bavail, full) => {
      diskWith(bavail);
      await expect(service.diskNearlyFull()).resolves.toBe(full);
    });

    it('counts a disk that cannot be read as having room', async () => {
      const warn = warnings();
      vi.spyOn(fs.promises, 'statfs').mockRejectedValue(new Error('no disk'));
      await expect(service.diskNearlyFull()).resolves.toBe(false);
      expect(warn).toHaveBeenCalled();
    });
  });

  describe('recordingsRunning', () => {
    it('counts the broadcasts on air whose recording runs', async () => {
      prisma.liveStream.count.mockResolvedValueOnce(2);
      await expect(service.recordingsRunning()).resolves.toBe(2);
      expect(prisma.liveStream.count).toHaveBeenCalledWith({
        where: { recordingStatus: 'RECORDING', status: 'LIVE' },
      });
    });
  });

  describe('what the lives take', () => {
    it('is each person on screen, for each of the others in their room', async () => {
      sdk.listRooms.mockResolvedValueOnce([
        // A host alone with 10 watching, two on screen with 5, nobody yet.
        { name: 's1', numParticipants: 11, numPublishers: 1 },
        { name: 's2', numParticipants: 7, numPublishers: 2 },
        { name: 's3', numParticipants: 0, numPublishers: 0 },
      ]);
      await expect(liveRooms.peopleSent()).resolves.toBe(10 + 12);
      sdk.listRooms.mockResolvedValueOnce([]);
      await expect(liveRooms.peopleSent()).resolves.toBe(0);
    });

    it('is not known when the live service cannot be asked', async () => {
      sdk.listRooms.mockRejectedValueOnce(new Error('unreachable'));
      await expect(liveRooms.peopleSent()).resolves.toBeNull();
    });

    it('is each camera and microphone being recorded', async () => {
      prisma.liveRecordingPart.count.mockResolvedValueOnce(6);
      await expect(service.tracksRecorded()).resolves.toBe(6);
      expect(prisma.liveRecordingPart.count).toHaveBeenCalledWith({
        where: { status: 'RECORDING' },
      });
    });

    it('is not known when what is recorded cannot be counted, or not in time', async () => {
      prisma.liveRecordingPart.count.mockRejectedValueOnce(new Error('down'));
      await expect(service.tracksRecorded()).resolves.toBeNull();

      vi.useFakeTimers();
      try {
        prisma.liveRecordingPart.count.mockReturnValueOnce(
          new Promise(() => {}),
        );
        const counted = service.tracksRecorded();
        await vi.advanceTimersByTimeAsync(3000);
        await expect(counted).resolves.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('openRooms', () => {
    it("names the live service's open rooms", async () => {
      sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }, { name: 's2' }]);
      await expect(liveRooms.openRooms()).resolves.toEqual(
        new Set(['s1', 's2']),
      );
    });

    it('is null when the live service fails or is not set up', async () => {
      sdk.listRooms.mockRejectedValueOnce(new Error('unreachable'));
      await expect(liveRooms.openRooms()).resolves.toBeNull();

      settings.LIVEKIT_API_KEY = undefined;
      await expect(liveRooms.openRooms()).resolves.toBeNull();
    });

    it('is null when the live service does not answer in time', async () => {
      vi.useFakeTimers();
      try {
        sdk.listRooms.mockReturnValueOnce(new Promise(() => {}));
        const rooms = liveRooms.openRooms();
        await vi.advanceTimersByTimeAsync(3000);
        await expect(rooms).resolves.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('isInRoom', () => {
    it('finds one whose connection answers, and changes nothing of theirs', async () => {
      sdk.updateParticipant.mockResolvedValueOnce({ identity: 'host' });
      await expect(liveRooms.isInRoom('s1', 'host')).resolves.toBe(true);
      expect(sdk.updateParticipant).toHaveBeenCalledWith('s1', 'host', {});
    });

    it.each([
      ['is not in the room', 'participant does not exist', 404, 'not_found'],
      [
        'is only in the copy, with no connection',
        'no response from servers',
        503,
        'unavailable',
      ],
    ])('does not find one who %s', async (_case, message, status, code) => {
      sdk.updateParticipant.mockRejectedValueOnce(
        new ServerError('twirp', message, status, code),
      );
      await expect(liveRooms.isInRoom('s1', 'host')).resolves.toBe(false);
    });

    it('waits for the live service to say that nobody answers', async () => {
      vi.useFakeTimers();
      try {
        sdk.updateParticipant.mockReturnValueOnce(
          new Promise((_, reject) => {
            setTimeout(
              () =>
                reject(
                  new ServerError(
                    'twirp',
                    'no response from servers',
                    503,
                    'unavailable',
                  ),
                ),
              4000,
            );
          }),
        );
        const isIn = liveRooms.isInRoom('s1', 'host');
        await vi.advanceTimersByTimeAsync(4000);
        await expect(isIn).resolves.toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not know when the live service fails or is late', async () => {
      sdk.updateParticipant.mockRejectedValueOnce(new Error('unreachable'));
      await expect(liveRooms.isInRoom('s1', 'host')).resolves.toBeNull();

      vi.useFakeTimers();
      try {
        sdk.updateParticipant.mockReturnValueOnce(new Promise(() => {}));
        const isIn = liveRooms.isInRoom('s1', 'host');
        await vi.advanceTimersByTimeAsync(7000);
        await expect(isIn).resolves.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('place', () => {
    it('does nothing where the environment has no recorder of its own', async () => {
      settings.LIVE_RECORDING_ENABLED = undefined;
      await expect(service.place('s1')).resolves.toBe('OFF');
      expect(prisma.liveStream.update).not.toHaveBeenCalled();
    });

    it.each([
      ['wss://project.livekit.cloud', undefined],
      ['wss://live.example.com', 'https://project.livekit.cloud/'],
    ])(
      'never records through the hosted service (%s, %s)',
      async (url, api) => {
        settings.LIVEKIT_URL = url;
        settings.LIVEKIT_API_URL = api;
        expect(service.isEnabled()).toBe(false);
        await service.place('s1');
        expect(prisma.liveStream.update).not.toHaveBeenCalled();
      },
    );

    it('opens a recording however many there are, without asking the recorder yet', async () => {
      prisma.liveStream.count.mockResolvedValue(200);
      await expect(service.place('s1')).resolves.toBe('RECORDING');
      expect(prisma.liveStream.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: {
          recordingStatus: 'RECORDING',
          recordingStartedAt: expect.any(Date),
        },
      });
      expect(sdk.startEgress).not.toHaveBeenCalled();
    });

    it('records nothing more when the disk is nearly full, and says so', async () => {
      diskWith(2);
      await expect(service.place('s1')).resolves.toBe('FAILED');
      expect(prisma.liveStream.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: { recordingStatus: 'FAILED' },
      });
    });

    it('leaves the broadcast as it is when its recording cannot be opened', async () => {
      prisma.liveStream.update.mockRejectedValue(new Error('db down'));
      await expect(service.place('s1')).resolves.toBe('FAILED');
    });
  });

  describe('recordTrack', () => {
    const live = (over: Record<string, unknown> = {}) => ({
      hostId: 'host-1',
      status: 'LIVE',
      recordingStatus: 'RECORDING',
      guests: [],
      ...over,
    });
    const camera = { sid: 'TR_V1', source: TrackSource.CAMERA };
    const microphone = { sid: 'TR_A1', source: TrackSource.MICROPHONE };
    const told = { guests: [{ id: 'g1' }] };
    // What the recorder was asked for.
    const asked = () => sdk.startEgress.mock.calls[0][0] as StartEgressRequest;

    beforeEach(() => {
      prisma.liveStream.findUnique.mockResolvedValue(live());
    });

    it("keeps the host's camera as it is sent, in a file of its own", async () => {
      await service.recordTrack('s1', 'host-1', camera);

      expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith({
        data: {
          streamId: 's1',
          role: 'HOST',
          profileId: null,
          kind: 'VIDEO',
          trackId: 'TR_V1',
          file: HOST_PART,
        },
        select: { id: true, file: true },
      });
      const request = asked();
      expect(request.roomName).toBe('s1');
      // Not encoded again: what takes nearly all of the server's work.
      expect(request.encoding).toEqual({
        case: 'preset',
        value: EncodingOptionsPreset.PASSTHROUGH,
      });
      expect(request.source.value).toMatchObject({
        video: { case: 'videoTrackId', value: 'TR_V1' },
      });
      expect(request.outputs).toHaveLength(1);
      expect(request.outputs[0].config.value).toMatchObject({
        filepath: `/out/${HOST_PART}`,
        // Only the recording: no file of the recorder's own beside it.
        disableManifest: true,
      });
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_NEW', status: 'RECORDING', egressId: null },
        data: { egressId: 'EG_1' },
      });
      // The browsers' address, asked over https.
      expect(sdk.hosts).toEqual(['https://live.example.com']);
    });

    it('keeps their microphone apart', async () => {
      await service.recordTrack('s1', 'host-1', microphone);
      expect(asked().source.value).toMatchObject({
        audio: { routes: [{ match: { case: 'trackId', value: 'TR_A1' } }] },
      });
      expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ kind: 'AUDIO', trackId: 'TR_A1' }),
        }),
      );
    });

    it('asks the API at its own address when one is set', async () => {
      settings.LIVEKIT_API_URL = 'http://livekit:7880';
      await service.recordTrack('s1', 'host-1', camera);
      expect(sdk.hosts).toEqual(['http://livekit:7880']);
    });

    it('records a guest on air, in files that name them', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(live(told));
      await service.recordTrack('s1', 'co-1', { ...camera, sid: 'TR_G1' });
      // Only one on air, and whose app told them of the recording.
      expect(
        prisma.liveStream.findUnique.mock.calls[0][0].select.guests.where,
      ).toEqual({ profileId: 'co-1', status: 'ON_AIR', toldRecorded: true });
      expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            role: 'COHOST',
            profileId: 'co-1',
            file: CO_PART,
          }),
        }),
      );
      expect(sdk.startEgress).toHaveBeenCalledTimes(1);
    });

    it('records nobody else: a guest who was not told, or who is not on air', async () => {
      await service.recordTrack('s1', 'co-1', camera);
      expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
      expect(sdk.startEgress).not.toHaveBeenCalled();
    });

    it.each([
      ['a screen', { sid: 'TR_S1', source: TrackSource.SCREEN_SHARE }],
      ['a name that is not one', { sid: '../x', source: TrackSource.CAMERA }],
    ])('does not record %s', async (_label, track) => {
      await service.recordTrack('s1', 'host-1', track);
      expect(prisma.liveStream.findUnique).not.toHaveBeenCalled();
      expect(sdk.startEgress).not.toHaveBeenCalled();
    });

    it('does nothing where recording is off', async () => {
      settings.LIVE_RECORDING_ENABLED = 'false';
      await service.recordTrack('s1', 'host-1', camera);
      expect(prisma.liveStream.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      [null],
      [live({ status: 'ENDED' })],
      [live({ recordingStatus: 'NONE' })],
      [live({ recordingStatus: 'PROCESSING' })],
    ])(
      'records nothing of a broadcast not being recorded (%o)',
      async (row) => {
        prisma.liveStream.findUnique.mockResolvedValue(row);
        await service.recordTrack('s1', 'host-1', camera);
        expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
      },
    );

    it('does not record the same one twice at once', async () => {
      own = [{ trackId: 'TR_V1', status: 'RECORDING' }];
      await service.recordTrack('s1', 'host-1', camera);
      expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
    });

    it('records it again when its recording ended and it is still sent, a few times', async () => {
      own = [
        { trackId: 'TR_V1', status: 'FAILED' },
        { trackId: 'TR_A1', status: 'RECORDING' },
      ];
      await service.recordTrack('s1', 'host-1', camera);
      expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ file: 'live-s1-host-TR_V1-2' }),
        }),
      );

      prisma.liveRecordingPart.create.mockClear();
      own = Array.from({ length: TRACK_TRIES_MAX }, () => ({
        trackId: 'TR_V1',
        status: 'FAILED',
      }));
      await service.recordTrack('s1', 'host-1', camera);
      expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
    });

    it('keeps no more files of one person than the most', async () => {
      own = Array.from({ length: PERSON_PARTS_MAX }, (_, n) => ({
        trackId: `TR_X${n}`,
        status: 'DONE',
      }));
      await service.recordTrack('s1', 'host-1', camera);
      expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
    });

    it('begins nothing more when the disk is nearly full', async () => {
      diskWith(2);
      await service.recordTrack('s1', 'host-1', camera);
      expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
    });

    it('records nothing when it was told of twice and the other came first', async () => {
      prisma.liveRecordingPart.create.mockRejectedValue(
        new Error('Unique constraint failed on the fields: (`file`)'),
      );
      await expect(
        service.recordTrack('s1', 'host-1', camera),
      ).resolves.toBeUndefined();
      expect(sdk.startEgress).not.toHaveBeenCalled();
    });

    it('gives the part up when the recorder refuses it, stops the job no part holds and deletes its file', async () => {
      // The answer timed out, but the recorder had started the job.
      sdk.startEgress.mockRejectedValue(new Error('timed out'));
      held = [{ egressId: 'EG_KEPT' }];
      sdk.listEgress.mockResolvedValue([
        job('EG_A'),
        job('EG_KEPT'),
        job('EG_B'),
      ]);
      sdk.stopEgress.mockRejectedValueOnce(
        new ServerError('twirp', 'EGRESS_ENDING', 412, 'failed_precondition'),
      );
      fs.writeFileSync(raw(HOST_FILE), 'raw');

      await service.recordTrack('s1', 'host-1', camera);

      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_NEW', status: 'RECORDING' },
        data: { status: 'FAILED', endedAt: expect.any(Date) },
      });
      expect(sdk.listEgress).toHaveBeenCalledWith({
        roomName: 's1',
        active: true,
      });
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_A'], ['EG_B']]);
      expect(fs.existsSync(raw(HOST_FILE))).toBe(false);
      // The broadcast goes on being recorded: it is asked for again.
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it('leaves the job of another part that waits for its own', async () => {
      sdk.startEgress.mockRejectedValue(new Error('refused'));
      const writes = (name: string) => [{ filename: `/out/${name}.webm` }];
      const askedFor = (name: string) => ({
        case: 'egress',
        value: {
          outputs: [
            { config: { case: 'file', value: { filepath: `/out/${name}` } } },
          ],
        },
      });
      sdk.listEgress.mockImplementation(async () => {
        // The microphone, asked for at the same moment: read once the jobs
        // are, or its own would be taken for a stray one.
        held = [{ egressId: null }];
        return [
          job('EG_OTHER', { fileResults: writes('live-s1-host-TR_A1-1') }),
          job('EG_SAYS', { fileResults: writes(HOST_PART) }),
          job('EG_ASKED', { request: askedFor(HOST_PART) }),
          job('EG_UNSAID'),
        ];
      });
      // One that cannot be stopped leaves the others.
      sdk.stopEgress.mockRejectedValueOnce(new Error('unreachable'));
      await service.recordTrack('s1', 'host-1', camera);
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_SAYS'], ['EG_ASKED']]);
    });

    it('stops the job when the check gave the part up before the recorder answered', async () => {
      prisma.liveRecordingPart.updateMany.mockResolvedValueOnce({ count: 0 });
      fs.writeFileSync(raw(HOST_FILE), 'raw');
      await service.recordTrack('s1', 'host-1', camera);
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
      expect(fs.existsSync(raw(HOST_FILE))).toBe(false);
    });

    it('does not throw when even giving the part up fails', async () => {
      sdk.startEgress.mockRejectedValue('busy');
      sdk.listEgress.mockRejectedValue(new Error('unreachable'));
      prisma.liveRecordingPart.updateMany.mockRejectedValue(new Error('down'));
      vi.spyOn(fs.promises, 'rm').mockRejectedValue(new Error('read-only'));
      await expect(
        service.recordTrack('s1', 'host-1', camera),
      ).resolves.toBeUndefined();
    });
  });

  describe('closeRoom', () => {
    it('closes the room of the broadcast, also where recording is off', async () => {
      settings.LIVE_RECORDING_ENABLED = 'false';
      sdk.deleteRoom.mockResolvedValueOnce(undefined);

      await liveRooms.closeRoom('s1');

      expect(sdk.deleteRoom).toHaveBeenCalledWith('s1');
    });

    it('a room already gone counts as closed', async () => {
      sdk.deleteRoom.mockRejectedValueOnce(
        new ServerError('twirp', 'room not found', 404, 'not_found'),
      );

      await expect(liveRooms.closeRoom('s1')).resolves.toBeUndefined();
    });

    it('any other failure is left to the log, not to the caller', async () => {
      sdk.deleteRoom.mockRejectedValueOnce(new Error('connection refused'));

      await expect(liveRooms.closeRoom('s1')).resolves.toBeUndefined();
    });
  });

  describe('closeRoomsLeftOpen', () => {
    it('closes the open rooms of broadcasts that are over, and no other', async () => {
      sdk.listRooms.mockResolvedValueOnce([
        { name: 's1' },
        { name: 's2' },
        { name: 'of-something-else' },
      ]);
      prisma.liveStream.findMany.mockResolvedValueOnce([{ id: 's1' }]);
      sdk.deleteRoom.mockResolvedValueOnce(undefined);

      await expect(liveRooms.closeRoomsLeftOpen(NOW)).resolves.toBe(1);

      expect(prisma.liveStream.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['s1', 's2', 'of-something-else'] },
          status: 'ENDED',
          // One that is ending now closes its own.
          endedAt: { lt: new Date(NOW.getTime() - 30_000) },
        },
        select: { id: true },
      });
      expect(sdk.deleteRoom.mock.calls).toEqual([['s1']]);
    });

    describe('someone a recent block did not take out', () => {
      const onAir = (
        blocks: [blockerId: string, blockedId: string][],
        guests: string[] = [],
      ) => {
        prisma.liveStream.findMany
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              id: 's1',
              hostId: 'host-1',
              guests: guests.map((profileId) => ({ profileId })),
            },
          ]);
        prisma.block.findMany.mockResolvedValueOnce(
          blocks.map(([blockerId, blockedId]) => ({ blockerId, blockedId })),
        );
      };
      const keptOut = (...ids: string[]) =>
        prisma.block.findFirst.mockImplementation(
          async ({ where }: { where: { OR: { blockerId: string }[] } }) =>
            where.OR.some(({ blockerId }) => ids.includes(blockerId))
              ? { id: 'b' }
              : null,
        );

      beforeEach(() => {
        sdk.removeParticipant.mockReset();
        sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }, { name: 's2' }]);
        prisma.liveStream.findUnique.mockResolvedValue({
          id: 's1',
          status: 'LIVE',
          hostId: 'host-1',
          audience: 'EVERYONE',
          host: shown,
        });
      });

      it('is taken out, whoever blocked whom, and nobody else', async () => {
        onAir(
          [
            ['host-1', 'ana'],
            ['bea', 'host-1'],
            ['guest-1', 'cai'],
            ['guest-1', 'host-1'],
          ],
          ['guest-1'],
        );
        // Cai was unblocked since.
        keptOut('ana', 'bea', 'guest-1');

        await liveRooms.closeRoomsLeftOpen(NOW);

        expect(sdk.removeParticipant.mock.calls).toEqual([
          ['s1', 'ana'],
          ['s1', 'bea'],
          ['s1', 'guest-1'],
        ]);
      });

      it('is looked for among the recent blocks of who is on air', async () => {
        onAir([], ['guest-1']);
        await liveRooms.closeRoomsLeftOpen(NOW);

        expect(prisma.liveStream.findMany.mock.calls[1][0].where).toEqual({
          id: { in: ['s1', 's2'] },
          status: 'LIVE',
        });
        const people = { in: ['host-1', 'guest-1'] };
        expect(prisma.block.findMany).toHaveBeenCalledWith({
          where: {
            createdAt: { gte: new Date(NOW.getTime() - RECENT_BLOCK_MS) },
            OR: [{ blockerId: people }, { blockedId: people }],
          },
          select: { blockerId: true, blockedId: true },
        });
        expect(sdk.removeParticipant).not.toHaveBeenCalled();
      });

      it('is left in, for the next time, when the database does not say', async () => {
        onAir([['guest-1', 'guest-2']], ['guest-1', 'guest-2']);
        prisma.liveStream.findUnique.mockRejectedValue(new Error('slow'));

        await liveRooms.closeRoomsLeftOpen(NOW);
        expect(sdk.removeParticipant).not.toHaveBeenCalled();
      });

      it('does not keep the others from being taken out when one cannot be', async () => {
        onAir([
          ['host-1', 'ana'],
          ['host-1', 'bea'],
        ]);
        keptOut('ana', 'bea');
        sdk.removeParticipant.mockRejectedValueOnce(new Error('unreachable'));

        await expect(liveRooms.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
        expect(sdk.removeParticipant).toHaveBeenLastCalledWith('s1', 'bea');
      });

      it('asks nothing more with no live on air, and never throws', async () => {
        prisma.liveStream.findMany
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]);
        await liveRooms.closeRoomsLeftOpen(NOW);
        expect(prisma.block.findMany).not.toHaveBeenCalled();

        sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }]);
        onAir([]);
        prisma.block.findMany
          .mockReset()
          .mockRejectedValueOnce(new Error('down'));
        await expect(liveRooms.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
      });
    });

    it('reads nothing with no room open, and never throws', async () => {
      sdk.listRooms.mockResolvedValueOnce([]);
      await expect(liveRooms.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
      sdk.listRooms.mockRejectedValueOnce(new Error('unreachable'));
      await expect(liveRooms.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
      expect(prisma.liveStream.findMany).not.toHaveBeenCalled();

      sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }]);
      prisma.liveStream.findMany.mockRejectedValueOnce(new Error('down'));
      await expect(liveRooms.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
    });
  });

  describe('stopPublishing', () => {
    it('takes away the right to publish, leaving the participant watching', async () => {
      sdk.updateParticipant.mockResolvedValueOnce({});

      await liveRooms.stopPublishing('s1', 'guest-1');

      expect(sdk.updateParticipant).toHaveBeenCalledWith('s1', 'guest-1', {
        permission: {
          canPublish: false,
          canPublishData: true,
          canSubscribe: true,
        },
      });
    });

    it('one no longer there counts as done', async () => {
      sdk.updateParticipant.mockRejectedValueOnce(
        new ServerError('twirp', 'participant not found', 404, 'not_found'),
      );

      await expect(
        liveRooms.stopPublishing('s1', 'guest-1'),
      ).resolves.toBeUndefined();
    });

    it('any other failure is left to the log, not to the caller', async () => {
      sdk.updateParticipant.mockRejectedValueOnce(new Error('refused'));

      await expect(
        liveRooms.stopPublishing('s1', 'guest-1'),
      ).resolves.toBeUndefined();
    });
  });

  describe('removeFromRoom', () => {
    it('takes one participant out of the room', async () => {
      sdk.removeParticipant.mockResolvedValueOnce(undefined);

      await liveRooms.removeFromRoom('s1', 'cohost-1');

      expect(sdk.removeParticipant).toHaveBeenCalledWith('s1', 'cohost-1');
    });

    it('one already gone counts as taken out', async () => {
      sdk.removeParticipant.mockRejectedValueOnce(
        new ServerError('twirp', 'participant not found', 404, 'not_found'),
      );

      await expect(
        liveRooms.removeFromRoom('s1', 'cohost-1'),
      ).resolves.toBeUndefined();
    });

    describe('when the live service does not answer', () => {
      beforeEach(() => {
        vi.useFakeTimers();
        sdk.removeParticipant.mockReset();
        prisma.liveStream.findUnique.mockResolvedValue({
          id: 's1',
          status: 'LIVE',
          hostId: 'host-1',
          audience: 'EVERYONE',
          host: shown,
        });
        // In a block with the host, unless a test says otherwise.
        prisma.block.findFirst.mockResolvedValue({ id: 'b' });
      });
      afterEach(() => {
        vi.useRealTimers();
        sdk.removeParticipant.mockReset();
      });

      it('lets the caller go on, and asks again until they are out', async () => {
        sdk.removeParticipant
          .mockRejectedValueOnce(new Error('refused'))
          .mockRejectedValueOnce(new Error('refused'))
          .mockResolvedValue(undefined);

        await expect(
          liveRooms.removeFromRoom('s1', 'cohost-1'),
        ).resolves.toBeUndefined();
        expect(sdk.removeParticipant).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(REMOVAL_AGAIN_MS[0]);
        expect(sdk.removeParticipant).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(REMOVAL_AGAIN_MS[1]);
        expect(sdk.removeParticipant).toHaveBeenCalledTimes(3);
        expect(sdk.removeParticipant).toHaveBeenLastCalledWith(
          's1',
          'cohost-1',
        );
        // Out: not asked for any more.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(sdk.removeParticipant).toHaveBeenCalledTimes(3);
      });

      it('asks no more for one who may be in it again', async () => {
        sdk.removeParticipant.mockRejectedValue(new Error('refused'));

        await liveRooms.removeFromRoom('s1', 'cohost-1');
        await vi.advanceTimersByTimeAsync(REMOVAL_AGAIN_MS[0]);
        expect(sdk.removeParticipant).toHaveBeenCalledTimes(2);

        // Unblocked meanwhile.
        prisma.block.findFirst.mockResolvedValue(null);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(sdk.removeParticipant).toHaveBeenCalledTimes(2);
      });

      it.each([
        ['banned meanwhile', () => ({ ...shown, isAccountBanned: true })],
        ['no longer there', () => null],
        [
          'not known, as nothing answers',
          () => {
            throw new Error('db down');
          },
        ],
      ])('goes on asking for one %s', async (_, profile) => {
        prisma.block.findFirst.mockResolvedValue(null);
        prisma.profile.findUnique.mockImplementation(async () => profile());
        sdk.removeParticipant
          .mockRejectedValueOnce(new Error('refused'))
          .mockResolvedValue(undefined);

        await liveRooms.removeFromRoom('s1', 'cohost-1');
        await vi.advanceTimersByTimeAsync(600_000);

        expect(sdk.removeParticipant).toHaveBeenCalledTimes(2);
      });

      it('gives up after the last try', async () => {
        sdk.removeParticipant.mockRejectedValue(new Error('refused'));

        await liveRooms.removeFromRoom('s1', 'cohost-1');
        await vi.advanceTimersByTimeAsync(600_000);

        expect(sdk.removeParticipant).toHaveBeenCalledTimes(
          1 + REMOVAL_AGAIN_MS.length,
        );
      });
    });
  });

  describe('stop and stopCoHost', () => {
    it('stop what is being recorded also once recording is switched off', async () => {
      settings.LIVE_RECORDING_ENABLED = 'false';
      held = [{ egressId: 'EG_1' }];
      await service.stop('s1');
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    it('stops every job of a broadcast that ended', async () => {
      held = [{ egressId: 'EG_1' }, { egressId: 'EG_C1' }];
      await service.stop('s1');
      expect(prisma.liveRecordingPart.findMany).toHaveBeenCalledWith({
        where: { streamId: 's1', status: 'RECORDING', egressId: { not: null } },
        select: { egressId: true },
      });
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_1'], ['EG_C1']]);
    });

    it("stops only that guest's job when one guest leaves", async () => {
      held = [{ egressId: 'EG_C1' }];
      await service.stopCoHost('s1', 'co-1');
      expect(prisma.liveRecordingPart.findMany).toHaveBeenCalledWith({
        where: {
          streamId: 's1',
          status: 'RECORDING',
          egressId: { not: null },
          role: 'COHOST',
          profileId: 'co-1',
        },
        select: { egressId: true },
      });
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_C1');
    });

    it.each([
      new ServerError('twirp', 'cannot stop', 412, 'failed_precondition'),
      new ServerError('twirp', 'egress not found', 404, 'not_found'),
      new ServerError('twirp', 'egress with status EGRESS_COMPLETE', 500),
    ])('takes a job already ending or over as stopped (%o)', async (answer) => {
      held = [{ egressId: 'EG_1' }];
      sdk.stopEgress.mockRejectedValue(answer);
      const warn = warnings();
      await service.stop('s1');
      expect(warn).not.toHaveBeenCalled();
    });

    it('stops the others when one cannot be', async () => {
      held = [{ egressId: 'EG_1' }, { egressId: 'EG_C1' }];
      sdk.stopEgress.mockRejectedValueOnce(new Error('unreachable'));
      await service.stop('s1');
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_C1');
    });

    it('does not throw when what is recorded cannot be read', async () => {
      prisma.liveRecordingPart.findMany.mockRejectedValueOnce(
        new Error('down'),
      );
      await expect(service.stop('s1')).resolves.toBeUndefined();
      expect(sdk.stopEgress).not.toHaveBeenCalled();
    });

    it('does not throw when the recorder cannot be reached', async () => {
      held = [{ egressId: 'EG_1' }];
      sdk.stopEgress.mockRejectedValue(new Error('unreachable'));
      await expect(service.stop('s1')).resolves.toBeUndefined();
    });
  });

  describe('check', () => {
    const hostPart = (over: Record<string, unknown> = {}) => ({
      id: 'P_HOST',
      role: 'HOST',
      egressId: 'EG_1',
      trackId: 'TR_V1',
      file: HOST_PART,
      status: 'RECORDING',
      startedAt: minutesAgo(10),
      endedAt: null,
      ...over,
    });
    const coPart = (over: Record<string, unknown> = {}) => ({
      id: 'P_CO',
      role: 'COHOST',
      egressId: 'EG_C1',
      trackId: 'TR_G1',
      file: CO_PART,
      status: 'RECORDING',
      startedAt: minutesAgo(5),
      endedAt: null,
      ...over,
    });
    const running = (over: Record<string, unknown> = {}) => ({
      id: 's1',
      status: 'LIVE',
      endedAt: null,
      recordingStartedAt: minutesAgo(10),
      recordingParts: [hostPart()],
      ...over,
    });
    const fileOf = (over: Record<string, unknown> = {}) => ({
      filename: `/out/${HOST_FILE}`,
      size: 1_000_000n,
      duration: 90_000_000_000n,
      startedAt: 0n,
      endedAt: 0n,
      ...over,
    });
    const jobs = (byId: Record<string, Record<string, unknown>>) =>
      sdk.listEgress.mockImplementation(async (args: { egressId?: string }) =>
        args.egressId && byId[args.egressId] ? [byId[args.egressId]] : [],
      );
    const doneHost = {
      role: 'HOST',
      file: HOST_FILE,
      status: 'DONE',
      startedAt: minutesAgo(10),
      endedAt: minutesAgo(1),
      sizeBytes: 1_000_000n,
    };
    const over = { status: 'ENDED', endedAt: minutesAgo(1) };

    it('does nothing where recording is off and none had begun', async () => {
      settings.LIVE_RECORDING_ENABLED = undefined;
      expect(await checks.check(NOW)).toBe(0);
      expect(prisma.liveStream.findFirst).toHaveBeenCalledWith({
        where: {
          OR: [
            { recordingStatus: { in: ['RECORDING', 'PROCESSING'] } },
            {
              recordingStatus: 'FAILED',
              recordingParts: { some: { status: 'RECORDING' } },
            },
          ],
        },
        select: { id: true },
      });
      expect(prisma.liveStream.findMany).not.toHaveBeenCalled();
    });

    it('goes on with those that had begun when recording was switched off', async () => {
      settings.LIVE_RECORDING_ENABLED = 'false';
      prisma.liveStream.findFirst.mockResolvedValueOnce({ id: 's1' });
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      stored = [{ ...doneHost, status: 'RECORDING' }];
      await checks.check(NOW);
      // Of a broadcast still on air: it is recorded no more.
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    it('stops and deletes what is still recorded of a broadcast told to be unrecorded', async () => {
      const stream = { id: 's9', endedAt: null };
      lost = [
        { ...coPart(), stream },
        { ...coPart({ id: 'P_2', egressId: 'EG_C2' }), stream },
      ];
      jobs({
        EG_C1: { status: EgressStatus.EGRESS_ACTIVE },
        EG_C2: { status: EgressStatus.EGRESS_COMPLETE, fileResults: [] },
      });
      fs.writeFileSync(raw(CO_FILE), 'raw');
      sdk.stopEgress.mockRejectedValueOnce(new Error('unreachable'));
      await checks.check(NOW);
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_C1']]);
      // The second was over: its file is deleted.
      expect(fs.existsSync(raw(CO_FILE))).toBe(false);
      expect(prisma.liveRecordingPart.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: 'RECORDING', stream: { recordingStatus: 'FAILED' } },
        }),
      );
    });

    it('reads each running recording with its parts', async () => {
      await checks.check(NOW);
      expect(prisma.liveStream.findMany).toHaveBeenCalledWith({
        where: { recordingStatus: 'RECORDING' },
        select: {
          id: true,
          status: true,
          endedAt: true,
          recordingParts: {
            select: {
              id: true,
              role: true,
              egressId: true,
              trackId: true,
              file: true,
              status: true,
              startedAt: true,
            },
            orderBy: { startedAt: 'asc' },
          },
        },
        orderBy: { id: 'asc' },
        take: 50,
      });
    });

    it('leaves a recording of a broadcast still on air', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ recordingParts: [hostPart(), coPart()] }),
      ]);
      jobs({
        EG_1: { status: EgressStatus.EGRESS_ACTIVE },
        EG_C1: { status: EgressStatus.EGRESS_ACTIVE },
      });
      stored = [{ ...doneHost, status: 'RECORDING' }];
      expect(await checks.check(NOW)).toBe(0);
      expect(sdk.stopEgress).not.toHaveBeenCalled();
      expect(prisma.liveRecordingPart.updateMany).not.toHaveBeenCalled();
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it('stops every part of a broadcast that ended', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({
          status: 'ENDED',
          endedAt: minutesAgo(1),
          recordingParts: [hostPart(), coPart()],
        }),
      ]);
      jobs({
        EG_1: { status: EgressStatus.EGRESS_STARTING },
        EG_C1: { status: EgressStatus.EGRESS_ACTIVE },
      });
      await checks.check(NOW);
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_1'], ['EG_C1']]);
    });

    it('goes on recording however long the broadcast is', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ recordingStartedAt: minutesAgo(24 * 60) }),
      ]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      await checks.check(NOW);
      expect(sdk.stopEgress).not.toHaveBeenCalled();
    });

    it('stops the recordings when the disk is nearly full, the broadcasts going on', async () => {
      diskWith(2);
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      await checks.check(NOW);
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    it('checks every running recording, a page after another', async () => {
      const page = Array.from({ length: 50 }, (_, i) =>
        running({ id: `a${i}`, recordingParts: [] }),
      );
      prisma.liveStream.findMany
        .mockResolvedValueOnce(page)
        .mockResolvedValueOnce([running({ id: 'z', ...over })]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      await checks.check(NOW);
      expect(prisma.liveStream.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { recordingStatus: 'RECORDING', id: { gt: 'a49' } },
        }),
      );
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    describe('while the broadcast goes on', () => {
      const sends = (identity: string, ...tracks: [string, TrackSource][]) => ({
        identity,
        tracks: tracks.map(([sid, source]) => ({ sid, source })),
      });

      beforeEach(() => {
        prisma.liveStream.findUnique.mockImplementation(
          async ({ select }: { select: { guests: { where: object } } }) => ({
            hostId: 'host-1',
            status: 'LIVE',
            recordingStatus: 'RECORDING',
            guests: 'toldRecorded' in select.guests.where ? [] : [{ id: 'g' }],
          }),
        );
        jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
        prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      });

      it('records what is sent and no part holds, and only that', async () => {
        sdk.listParticipants.mockResolvedValue([
          sends(
            'host-1',
            ['TR_V1', TrackSource.CAMERA],
            ['TR_A1', TrackSource.MICROPHONE],
          ),
          sends('watching'),
          // Nobody told them.
          sends('co-9', ['TR_G9', TrackSource.CAMERA]),
        ]);
        await checks.check(NOW);
        expect(sdk.listParticipants).toHaveBeenCalledWith('s1');
        expect(
          prisma.liveRecordingPart.create.mock.calls.map(
            ([{ data }]) => data.trackId,
          ),
        ).toEqual(['TR_A1']);
      });

      it('begins again what the recorder lost while it is still sent', async () => {
        jobs({ EG_1: { status: EgressStatus.EGRESS_FAILED, error: 'boom' } });
        own = [{ trackId: 'TR_V1', status: 'FAILED' }];
        sdk.listParticipants.mockResolvedValue([
          sends('host-1', ['TR_V1', TrackSource.CAMERA]),
        ]);
        await checks.check(NOW);
        expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ file: 'live-s1-host-TR_V1-2' }),
          }),
        );
      });

      it('clears what a part that ended a moment ago left, however its broadcast is', async () => {
        prisma.liveStream.findMany.mockReset().mockResolvedValue([]);
        ended = [
          { streamId: 's1', status: 'FAILED', file: HOST_PART },
          { streamId: 's9', status: 'DONE', file: CO_FILE },
        ];
        fs.writeFileSync(raw(CO_FILE), 'raw');
        sdk.listEgress.mockResolvedValue([
          job('EG_LATE', { fileResults: [{ filename: `/out/${HOST_PART}` }] }),
        ]);
        fs.writeFileSync(raw(HOST_FILE), 'raw');
        await checks.check(NOW);
        expect(sdk.stopEgress.mock.calls).toEqual([['EG_LATE']]);
        expect(fs.existsSync(raw(HOST_FILE))).toBe(false);
        expect(fs.existsSync(raw(CO_FILE))).toBe(false);
        expect(prisma.liveRecordingPart.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              endedAt: { gt: minutesAgo(10) },
              OR: [
                { status: 'FAILED', egressId: null },
                {
                  status: 'DONE',
                  // Not one that only lost its replay, whose files are kept.
                  stream: {
                    recordingStatus: 'FAILED',
                    recordingParts: {
                      none: { role: 'HOST', status: { not: 'FAILED' } },
                    },
                  },
                },
              ],
            },
          }),
        );
      });

      it('deletes what was kept of the guests of a broadcast not recorded, unless something of its host is', async () => {
        const unrecorded = () =>
          running({
            recordingParts: [
              ...Array.from({ length: 3 }, () =>
                hostPart({ status: 'FAILED' }),
              ),
              coPart({ status: 'DONE', file: CO_FILE }),
            ],
          });
        fs.writeFileSync(raw(CO_FILE), 'raw');
        prisma.liveStream.findMany.mockReset().mockResolvedValue([]);
        // Something of the host began to be kept meanwhile.
        prisma.liveStream.findMany.mockResolvedValueOnce([unrecorded()]);
        prisma.liveStream.updateMany.mockResolvedValueOnce({ count: 0 });
        await checks.check(NOW);
        expect(fs.existsSync(raw(CO_FILE))).toBe(true);

        prisma.liveStream.findMany.mockResolvedValueOnce([unrecorded()]);
        await checks.check(NOW);
        expect(prisma.liveStream.updateMany).toHaveBeenLastCalledWith({
          where: {
            id: 's1',
            recordingStatus: 'RECORDING',
            recordingParts: {
              none: { role: 'HOST', status: { not: 'FAILED' } },
            },
          },
          data: { recordingStatus: 'FAILED' },
        });
        expect(fs.existsSync(raw(CO_FILE))).toBe(false);
      });

      it.each([
        ['nothing of the host was taken in three tries', {}, 3, true],
        ['it was asked for twice', {}, 2, false],
        ['something else of theirs is kept', { status: 'DONE' }, 3, false],
        ['it was of a guest', { role: 'COHOST', status: 'DONE' }, 3, true],
      ])(
        'counts it as not recorded, or not yet, when %s',
        async (_label, other, tries, lost) => {
          prisma.liveStream.findMany.mockReset().mockResolvedValue([]);
          prisma.liveStream.findMany.mockResolvedValueOnce([
            running({
              recordingParts: [
                ...Array.from({ length: tries }, () =>
                  hostPart({ status: 'FAILED', egressId: null }),
                ),
                hostPart({ status: 'FAILED', trackId: 'TR_A1', ...other }),
              ],
            }),
          ]);
          // What there is of a guest is stopped too.
          held = [{ egressId: 'EG_C1' }];
          await checks.check(NOW);
          const told = prisma.liveStream.updateMany.mock.calls.filter(
            ([args]) =>
              (args as { data: { recordingStatus: string } }).data
                .recordingStatus === 'FAILED',
          );
          expect(told).toHaveLength(lost ? 1 : 0);
          expect(sdk.stopEgress.mock.calls).toEqual(lost ? [['EG_C1']] : []);
        },
      );

      it('is not made into its replay though every part is over', async () => {
        jobs({
          EG_1: {
            status: EgressStatus.EGRESS_COMPLETE,
            fileResults: [fileOf()],
          },
        });
        stored = [doneHost];
        expect(await checks.check(NOW)).toBe(0);
        expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
      });

      it.each([
        [
          'nobody is in the room',
          new ServerError('twirp', 'x', 404, 'not_found'),
          0,
        ],
        ['the live service does not answer', new Error('unreachable'), 1],
      ])('goes on when %s', async (_label, answer, times) => {
        sdk.listParticipants.mockRejectedValue(answer);
        const warn = warnings();
        await checks.check(NOW);
        expect(warn).toHaveBeenCalledTimes(times);
      });
    });

    it('leaves a part the recorder is closing', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running(over)]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ENDING } });
      expect(await checks.check(NOW)).toBe(0);
      expect(prisma.liveRecordingPart.updateMany).not.toHaveBeenCalled();
    });

    it('saves a recording longer than the time the database can keep', async () => {
      const days = 25n * 24n * 3600n * 1_000_000_000n;
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({
        EG_1: {
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [fileOf({ duration: days })],
        },
      });
      await checks.check(NOW);
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'DONE',
            durationMs: 2_147_483_647,
          }),
        }),
      );
    });

    it.each([EgressStatus.EGRESS_COMPLETE, EgressStatus.EGRESS_LIMIT_REACHED])(
      "takes the host's file and makes the recording into its replay (status %s)",
      async (status) => {
        prisma.liveStream.findMany.mockResolvedValueOnce([running(over)]);
        jobs({ EG_1: { status, fileResults: [fileOf()] } });
        stored = [doneHost];

        expect(await checks.check(NOW)).toBe(1);

        expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
          where: { id: 'P_HOST', status: 'RECORDING', egressId: 'EG_1' },
          data: {
            status: 'DONE',
            file: HOST_FILE,
            durationMs: 90_000,
            sizeBytes: 1_000_000n,
            endedAt: NOW,
          },
        });
        expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
          where: { id: 's1', recordingStatus: 'RECORDING' },
          data: {
            recordingStatus: 'PROCESSING',
            recordingFile: HOST_FILE,
            recordingDurationMs: 9 * 60_000,
            recordingSizeBytes: 1_000_000n,
          },
        });
        expect(replays.enqueue).toHaveBeenCalledWith('s1');
      },
    );

    it('keeps the moments the recorder says the file began and ended', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      const began = minutesAgo(9);
      jobs({
        EG_1: {
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [
            fileOf({
              startedAt: BigInt(began.getTime()) * 1_000_000n,
              endedAt: BigInt(NOW.getTime() - 1000) * 1_000_000n,
            }),
          ],
        },
      });
      await checks.check(NOW);
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            startedAt: began,
            endedAt: new Date(NOW.getTime() - 1000),
          }),
        }),
      );
    });

    it('lasts from the first of the host to the last, and waits while a part is still recorded', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running(over)]);
      jobs({});
      stored = [
        { ...doneHost, endedAt: minutesAgo(8) },
        // Back after their connection was lost.
        {
          ...doneHost,
          file: 'later',
          startedAt: minutesAgo(7),
          endedAt: minutesAgo(3),
          sizeBytes: 20n,
        },
        // Their microphone, still open when the camera was closed.
        {
          ...doneHost,
          file: 'sound',
          startedAt: minutesAgo(6),
          endedAt: minutesAgo(2),
          sizeBytes: null,
        },
        { role: 'COHOST', file: CO_FILE, status: 'DONE', sizeBytes: 500n },
        { role: 'COHOST', file: 'y', status: 'FAILED', sizeBytes: 7n },
      ];
      await checks.check(NOW);
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            recordingFile: HOST_FILE,
            recordingDurationMs: 8 * 60_000,
            recordingSizeBytes: 1_000_520n,
          }),
        }),
      );

      prisma.liveStream.updateMany.mockClear();
      prisma.liveStream.findMany.mockResolvedValueOnce([running(over)]);
      stored = [doneHost, { role: 'COHOST', status: 'RECORDING' }];
      await checks.check(NOW);
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it('still counts the recording finished when its replay cannot be asked for now', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running(over)]);
      jobs({});
      stored = [doneHost];
      replays.enqueue.mockRejectedValue(new Error('redis down'));
      expect(await checks.check(NOW)).toBe(1);
    });

    it('counts nothing when another server finished it first', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running(over)]);
      jobs({});
      stored = [doneHost];
      prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });
      expect(await checks.check(NOW)).toBe(0);
      expect(replays.enqueue).not.toHaveBeenCalled();
    });

    it('marks failed a recording whose replay was lost', async () => {
      prisma.liveStream.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 's7' }]);
      replays.recover.mockResolvedValueOnce('failed');
      await checks.check(NOW);
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
        where: { id: 's7', recordingStatus: 'PROCESSING' },
        data: { recordingStatus: 'FAILED' },
      });
    });

    it('asks again for the replay of each recording still waiting for one', async () => {
      prisma.liveStream.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 's7' }, { id: 's8' }]);
      replays.recover.mockRejectedValueOnce('redis down');
      await checks.check(NOW);
      expect(prisma.liveStream.findMany).toHaveBeenLastCalledWith({
        where: { recordingStatus: 'PROCESSING' },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 50,
      });
      expect(replays.recover).toHaveBeenCalledWith('s7');
      expect(replays.recover).toHaveBeenCalledWith('s8');
    });

    it('looks at every recording waiting for its replay, however many', async () => {
      const page = Array.from({ length: 50 }, (_, n) => ({ id: `w${n}` }));
      prisma.liveStream.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(page)
        .mockResolvedValueOnce([{ id: 'last' }]);
      await checks.check(NOW);
      expect(prisma.liveStream.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { recordingStatus: 'PROCESSING', id: { gt: 'w49' } },
        }),
      );
      expect(replays.recover).toHaveBeenCalledTimes(51);
      expect(replays.recover).toHaveBeenLastCalledWith('last');
    });

    it.each([
      ['no file', []],
      ['an empty file', [fileOf({ size: 0n })]],
      ['a file of another name', [fileOf({ filename: '/out/other.webm' })]],
      [
        'a kind of file never asked for',
        [fileOf({ filename: `/out/${HOST_PART}.json` })],
      ],
    ])('gives up a finished part with %s', async (_label, files) => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({
        EG_1: { status: EgressStatus.EGRESS_COMPLETE, fileResults: files },
      });
      await checks.check(NOW);
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_HOST', status: 'RECORDING', egressId: 'EG_1' },
        data: { status: 'FAILED', endedAt: expect.any(Date) },
      });
    });

    it.each([EgressStatus.EGRESS_FAILED, EgressStatus.EGRESS_ABORTED])(
      'gives up a part the recorder gave up (status %s)',
      async (status) => {
        prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
        jobs({ EG_1: { status, error: 'boom' } });
        await checks.check(NOW);
        expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
          where: { id: 'P_HOST', status: 'RECORDING', egressId: 'EG_1' },
          data: { status: 'FAILED', endedAt: expect.any(Date) },
        });
      },
    );

    it("gives the recording up when no part of the host's holds a file, and deletes the guests'", async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ ...over, recordingParts: [] }),
      ]);
      stored = [
        { role: 'HOST', file: HOST_FILE, status: 'FAILED' },
        { role: 'COHOST', file: CO_FILE, status: 'DONE' },
      ];
      fs.writeFileSync(raw(CO_FILE), 'raw');

      expect(await checks.check(NOW)).toBe(0);

      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
        where: { id: 's1', recordingStatus: 'RECORDING' },
        data: { recordingStatus: 'FAILED' },
      });
      expect(fs.existsSync(raw(CO_FILE))).toBe(false);
    });

    it('leaves the files when another server gave the recording up first', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ ...over, recordingParts: [] }),
      ]);
      stored = [{ role: 'COHOST', file: CO_FILE, status: 'DONE' }];
      prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });
      fs.writeFileSync(raw(CO_FILE), 'raw');
      await checks.check(NOW);
      expect(fs.existsSync(raw(CO_FILE))).toBe(true);
    });

    it('gives up a part whose job was never answered for', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({
          recordingParts: [
            hostPart({ egressId: null, startedAt: minutesAgo(3) }),
            coPart({ egressId: null, startedAt: minutesAgo(1) }),
          ],
        }),
        running({
          id: 's2',
          recordingParts: [
            hostPart({ id: 'P_2', egressId: null, startedAt: minutesAgo(3) }),
          ],
        }),
      ]);
      sdk.listEgress.mockResolvedValue([job('EG_LATE')]);
      fs.writeFileSync(raw(HOST_FILE), 'raw');
      fs.writeFileSync(raw(CO_FILE), 'raw');
      // s2's part was given up by another server first.
      prisma.liveRecordingPart.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      await checks.check(NOW);

      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledTimes(2);
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_HOST', status: 'RECORDING', egressId: null },
        data: { status: 'FAILED', endedAt: expect.any(Date) },
      });
      // Only the one given up here has its stray jobs stopped.
      expect(sdk.listEgress).toHaveBeenCalledTimes(1);
      expect(sdk.listEgress).toHaveBeenCalledWith({
        roomName: 's1',
        active: true,
      });
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_LATE');
      expect(fs.existsSync(raw(HOST_FILE))).toBe(false);
      expect(fs.existsSync(raw(CO_FILE))).toBe(true);
    });

    it.each([
      ['no longer knows', []],
      // A recorder that was stopped at once says so for ever.
      [
        'says is still being recorded',
        [{ status: EgressStatus.EGRESS_ACTIVE }],
      ],
      ['never closes', [{ status: EgressStatus.EGRESS_ENDING }]],
    ])(
      'gives up a part the recorder %s, an hour after the broadcast',
      async (_label, answer) => {
        sdk.listEgress.mockResolvedValue(answer);
        prisma.liveStream.findMany.mockResolvedValueOnce([
          running({ status: 'ENDED', endedAt: minutesAgo(61) }),
          running({
            id: 's2',
            status: 'ENDED',
            endedAt: minutesAgo(5),
            recordingParts: [hostPart({ id: 'P_2' })],
          }),
          // Still on air: waited for until it ends.
          running({
            id: 's3',
            recordingStartedAt: minutesAgo(301),
            recordingParts: [hostPart({ id: 'P_3' })],
          }),
        ]);
        await checks.check(NOW);
        const given = prisma.liveRecordingPart.updateMany.mock.calls.map(
          ([args]) => (args as { where: { id: string } }).where.id,
        );
        expect(given).toEqual(['P_HOST']);
      },
    );

    it('never runs two checks at once on one server', async () => {
      let release: (rows: unknown[]) => void = () => {};
      prisma.liveStream.findMany.mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const first = checks.check(NOW);
      expect(await checks.check(NOW)).toBe(0);
      await vi.waitFor(() =>
        expect(prisma.liveStream.findMany).toHaveBeenCalledTimes(1),
      );
      release([]);
      await first;
      await checks.check(NOW);
      // Two reads a check: the running recordings, then those waiting.
      expect(prisma.liveStream.findMany).toHaveBeenCalledTimes(4);
    });

    it('goes on with the others when one cannot be checked', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running(over),
        running({
          ...over,
          id: 's2',
          recordingParts: [hostPart({ egressId: 'EG_2' })],
        }),
      ]);
      sdk.listEgress
        .mockRejectedValueOnce('unreachable')
        .mockResolvedValueOnce([{ status: EgressStatus.EGRESS_ACTIVE }]);
      stored = [doneHost];
      const warn = warnings();
      expect(await checks.check(NOW)).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('never throws out of the schedule', async () => {
      prisma.liveStream.findMany.mockRejectedValue(new Error('db down'));
      await expect(checks.check()).resolves.toBe(0);
    });
  });
});
