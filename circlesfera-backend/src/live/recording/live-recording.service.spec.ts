import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { EgressStatus, ServerError } from 'livekit-server-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { LiveReplaysService } from '../../uploads/services/live-replays.service.js';
import { COHOST_PARTS_MAX } from './live-recording.constants.js';
import {
  LiveRecordingService,
  RECENT_BLOCK_MS,
  REMOVAL_AGAIN_MS,
} from './live-recording.service.js';

const sdk = vi.hoisted(() => ({
  createRoom: vi.fn(),
  listRooms: vi.fn(),
  deleteRoom: vi.fn(),
  removeParticipant: vi.fn(),
  updateParticipant: vi.fn(),
  startParticipantEgress: vi.fn(),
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
        startParticipantEgress: sdk.startParticipantEgress,
        stopEgress: sdk.stopEgress,
        listEgress: sdk.listEgress,
      });
    }),
    RoomServiceClient: vi.fn(function (this: object) {
      Object.assign(this, {
        createRoom: sdk.createRoom,
        listRooms: sdk.listRooms,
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
const HOST_FILE = 'live-s1-host.mp4';
const CO_FILE = 'live-s1-guest-co-1-1.mp4';

type Mock = ReturnType<typeof vi.fn>;

describe('LiveRecordingService', () => {
  let settings: Record<string, string | undefined>;
  let tx: {
    liveStream: { update: Mock };
    liveRecordingPart: { create: Mock };
  };
  let prisma: {
    $transaction: Mock;
    liveStream: {
      findUnique: Mock;
      findFirst: Mock;
      findMany: Mock;
      update: Mock;
      updateMany: Mock;
      count: Mock;
    };
    liveRecordingPart: { create: Mock; findMany: Mock; updateMany: Mock };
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
  let held: { egressId: string }[];
  let stored: Record<string, unknown>[];
  let service: LiveRecordingService;
  let recordings: string;
  const raw = (file: string) => path.join(recordings, file);
  let replays: { enqueue: Mock; recover: Mock };
  // The share of the recordings' disk that is free, out of 100.
  const diskWith = (bavail: number) =>
    vi
      .spyOn(fs.promises, 'statfs')
      .mockResolvedValue({ bavail, blocks: 100 } as fs.StatsFs);
  const warnings = () =>
    vi.spyOn(
      (service as unknown as { logger: { warn: () => void } }).logger,
      'warn',
    );

  beforeEach(() => {
    vi.clearAllMocks();
    recordings = fs.mkdtempSync(path.join(os.tmpdir(), 'live-recording-'));
    vi.stubEnv('LIVE_RECORDINGS_DIR', recordings);
    sdk.hosts.length = 0;
    held = [];
    stored = [];
    settings = {
      LIVE_RECORDING_ENABLED: 'true',
      LIVEKIT_URL: 'wss://live.example.com',
      LIVEKIT_API_KEY: 'key',
      LIVEKIT_API_SECRET: 'secret',
    };
    tx = {
      liveStream: { update: vi.fn() },
      liveRecordingPart: { create: vi.fn(async () => ({ id: 'P_HOST' })) },
    };
    prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      liveStream: {
        findUnique: vi.fn(),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
        update: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 1 })),
        count: vi.fn(async () => 0),
      },
      liveRecordingPart: {
        create: vi.fn(async (args: { data: { file: string } }) => ({
          id: 'P_CO',
          file: args.data.file,
        })),
        findMany: vi.fn(async (args: { select: { role?: boolean } }) =>
          args.select.role ? stored : held,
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
    sdk.createRoom.mockResolvedValue({});
    sdk.startParticipantEgress.mockResolvedValue({ egressId: 'EG_1' });
    sdk.stopEgress.mockResolvedValue({});
    sdk.listEgress.mockResolvedValue([]);
    replays = {
      enqueue: vi.fn(async () => undefined),
      recover: vi.fn(async () => 'waiting'),
    };
    diskWith(50);
    service = new LiveRecordingService(
      prisma as unknown as PrismaService,
      { get: (key: string) => settings[key] } as unknown as ConfigService,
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
      [7, true],
      [8, false],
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

  describe('openRooms', () => {
    it("names the live service's open rooms", async () => {
      sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }, { name: 's2' }]);
      await expect(service.openRooms()).resolves.toEqual(new Set(['s1', 's2']));
    });

    it('is null when the live service fails or is not set up', async () => {
      sdk.listRooms.mockRejectedValueOnce(new Error('unreachable'));
      await expect(service.openRooms()).resolves.toBeNull();

      settings.LIVEKIT_API_KEY = undefined;
      await expect(service.openRooms()).resolves.toBeNull();
    });

    it('is null when the live service does not answer in time', async () => {
      vi.useFakeTimers();
      try {
        sdk.listRooms.mockReturnValueOnce(new Promise(() => {}));
        const rooms = service.openRooms();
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
      await expect(service.isInRoom('s1', 'host')).resolves.toBe(true);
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
      await expect(service.isInRoom('s1', 'host')).resolves.toBe(false);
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
        const isIn = service.isInRoom('s1', 'host');
        await vi.advanceTimersByTimeAsync(4000);
        await expect(isIn).resolves.toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not know when the live service fails or is late', async () => {
      sdk.updateParticipant.mockRejectedValueOnce(new Error('unreachable'));
      await expect(service.isInRoom('s1', 'host')).resolves.toBeNull();

      vi.useFakeTimers();
      try {
        sdk.updateParticipant.mockReturnValueOnce(new Promise(() => {}));
        const isIn = service.isInRoom('s1', 'host');
        await vi.advanceTimersByTimeAsync(7000);
        await expect(isIn).resolves.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('place and begin', () => {
    // As a live that starts uses them: a place, then the recorder asked for
    // the part it holds.
    const start = async (streamId: string, host: string) => {
      const place = await service.place(streamId);
      if (!place.partId) return place.status;
      return service.begin(streamId, host, place.partId);
    };

    it('does nothing where the environment has no recorder of its own', async () => {
      settings.LIVE_RECORDING_ENABLED = undefined;
      await expect(start('s1', 'host-1')).resolves.toBe('OFF');
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(sdk.startParticipantEgress).not.toHaveBeenCalled();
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
        await start('s1', 'host-1');
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it("records the host's own camera and microphone to one MP4 file", async () => {
      await expect(start('s1', 'host-1')).resolves.toBe('RECORDING');

      expect(tx.liveStream.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: {
          recordingStatus: 'RECORDING',
          recordingStartedAt: expect.any(Date),
        },
      });
      expect(tx.liveRecordingPart.create).toHaveBeenCalledWith({
        data: { streamId: 's1', role: 'HOST', file: HOST_FILE },
        select: { id: true },
      });
      expect(sdk.createRoom).toHaveBeenCalledWith({
        name: 's1',
        emptyTimeout: 300,
      });
      const [room, identity, output, options] =
        sdk.startParticipantEgress.mock.calls[0];
      expect(room).toBe('s1');
      expect(identity).toBe('host-1');
      expect(output.file.filepath).toBe(`/out/${HOST_FILE}`);
      // Only the recording: no file of the recorder's own beside it.
      expect(output.file.disableManifest).toBe(true);
      expect(options.encodingOptions).toMatchObject({
        width: 720,
        height: 1280,
        framerate: 30,
        videoBitrate: 1500,
        audioBitrate: 96,
        keyFrameInterval: 2,
      });
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_HOST', status: 'RECORDING', egressId: null },
        data: { egressId: 'EG_1' },
      });
      // The browsers' address, asked over https.
      expect(sdk.hosts).toEqual(['https://live.example.com']);
    });

    it('asks the API at its own address when one is set', async () => {
      settings.LIVEKIT_API_URL = 'http://livekit:7880';
      await start('s1', 'host-1');
      expect(sdk.hosts).toEqual(['http://livekit:7880']);
    });

    it('records however many are being recorded', async () => {
      prisma.liveStream.count.mockResolvedValue(200);
      await expect(start('s1', 'host-1')).resolves.toBe('RECORDING');
      expect(sdk.startParticipantEgress).toHaveBeenCalledTimes(1);
    });

    it('records nothing more when the disk is nearly full, and says so', async () => {
      diskWith(2);
      await expect(start('s1', 'host-1')).resolves.toBe('FAILED');
      expect(prisma.liveStream.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: { recordingStatus: 'FAILED' },
      });
      expect(tx.liveRecordingPart.create).not.toHaveBeenCalled();
      expect(sdk.startParticipantEgress).not.toHaveBeenCalled();
    });

    it('opens a recording without asking the recorder, then begins it apart', async () => {
      await expect(service.place('s1')).resolves.toEqual({
        status: 'RECORDING',
        partId: 'P_HOST',
      });
      expect(sdk.createRoom).not.toHaveBeenCalled();
      expect(sdk.startParticipantEgress).not.toHaveBeenCalled();

      await expect(service.begin('s1', 'host-1', 'P_HOST')).resolves.toBe(
        'RECORDING',
      );
      expect(sdk.startParticipantEgress).toHaveBeenCalledTimes(1);
    });

    it('leaves the broadcast as it is when its recording cannot be opened', async () => {
      prisma.$transaction.mockRejectedValue(new Error('db down'));
      await expect(start('s1', 'host-1')).resolves.toBe('FAILED');
      expect(sdk.startParticipantEgress).not.toHaveBeenCalled();
    });

    it('marks the part and the recording failed when the recorder refuses it', async () => {
      sdk.startParticipantEgress.mockRejectedValue('no recorder');
      await expect(start('s1', 'host-1')).resolves.toBe('FAILED');
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_HOST', status: 'RECORDING' },
        data: { status: 'FAILED', endedAt: expect.any(Date) },
      });
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
        where: { id: 's1', recordingStatus: 'RECORDING' },
        data: { recordingStatus: 'FAILED' },
      });
    });

    it('stops the jobs no part holds, and deletes the file it began', async () => {
      // The answer timed out, but the recorder had started the job.
      sdk.startParticipantEgress.mockRejectedValue(new Error('timed out'));
      held = [{ egressId: 'EG_KEPT' }];
      sdk.listEgress.mockResolvedValue([
        { egressId: 'EG_A' },
        { egressId: 'EG_KEPT' },
        { egressId: 'EG_B' },
      ]);
      sdk.stopEgress.mockRejectedValueOnce(
        new ServerError('twirp', 'EGRESS_ENDING', 412, 'failed_precondition'),
      );
      fs.writeFileSync(raw(HOST_FILE), 'raw');

      await start('s1', 'host-1');

      expect(sdk.listEgress).toHaveBeenCalledWith({
        roomName: 's1',
        active: true,
      });
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_A'], ['EG_B']]);
      expect(fs.existsSync(raw(HOST_FILE))).toBe(false);
    });

    it('stops the job when the check gave the part up before the recorder answered', async () => {
      prisma.liveRecordingPart.updateMany.mockResolvedValueOnce({ count: 0 });
      fs.writeFileSync(raw(HOST_FILE), 'raw');

      await start('s1', 'host-1');

      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
      expect(fs.existsSync(raw(HOST_FILE))).toBe(false);
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it('still marks the recording failed when stray jobs cannot be listed', async () => {
      sdk.startParticipantEgress.mockRejectedValue(new Error('timed out'));
      sdk.listEgress.mockRejectedValue(new Error('unreachable'));
      vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(new Error('read-only'));
      await start('s1', 'host-1');
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { recordingStatus: 'FAILED' } }),
      );
    });

    it('does not throw when even marking the failure fails', async () => {
      sdk.createRoom.mockRejectedValue(new Error('no live service'));
      prisma.liveRecordingPart.updateMany.mockRejectedValue('db down');
      prisma.liveStream.updateMany.mockRejectedValue(new Error('db down'));
      await expect(start('s1', 'host-1')).resolves.toBe('FAILED');
    });
  });

  describe('startCoHost', () => {
    const live = (parts: Record<string, unknown>[] = []) => ({
      status: 'LIVE',
      recordingStatus: 'RECORDING',
      recordingParts: parts,
    });

    it('does nothing where recording is off', async () => {
      settings.LIVE_RECORDING_ENABLED = 'false';
      await service.startCoHost('s1', 'co-1');
      expect(prisma.liveStream.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      [null],
      [{ ...live(), status: 'ENDED' }],
      [{ ...live(), recordingStatus: 'SKIPPED_LIMIT' }],
    ])(
      'records no co-host of a broadcast not being recorded (%o)',
      async (row) => {
        prisma.liveStream.findUnique.mockResolvedValue(row);
        await service.startCoHost('s1', 'co-1');
        expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
        expect(sdk.startParticipantEgress).not.toHaveBeenCalled();
      },
    );

    it("records the guest's own camera and microphone as their next part, named for them", async () => {
      prisma.liveStream.findUnique.mockResolvedValue(
        live([
          { egressId: 'EG_C1', status: 'DONE', profileId: 'co-1' },
          // Another guest's parts count for neither the number nor the name.
          { egressId: 'EG_X1', status: 'DONE', profileId: 'co-2' },
          { egressId: 'EG_X2', status: 'DONE', profileId: 'co-2' },
        ]),
      );
      sdk.startParticipantEgress.mockResolvedValue({ egressId: 'EG_C2' });

      await service.startCoHost('s1', 'co-1');

      expect(prisma.liveStream.findUnique).toHaveBeenCalledWith({
        where: { id: 's1' },
        select: {
          status: true,
          recordingStatus: true,
          recordingParts: {
            where: { role: 'COHOST' },
            select: { egressId: true, status: true, profileId: true },
          },
        },
      });
      expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith({
        data: {
          streamId: 's1',
          role: 'COHOST',
          profileId: 'co-1',
          file: 'live-s1-guest-co-1-2.mp4',
        },
        select: { id: true, file: true },
      });
      const [room, identity, output] = sdk.startParticipantEgress.mock.calls[0];
      expect([room, identity, output.file.filepath]).toEqual([
        's1',
        'co-1',
        '/out/live-s1-guest-co-1-2.mp4',
      ]);
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_CO', status: 'RECORDING', egressId: null },
        data: { egressId: 'EG_C2' },
      });
      expect(sdk.createRoom).not.toHaveBeenCalled();
    });

    it.each([
      ['being started', null, []],
      ['recording', 'EG_C1', [{ status: EgressStatus.EGRESS_ACTIVE }]],
      ['starting', 'EG_C1', [{ status: EgressStatus.EGRESS_STARTING }]],
    ])(
      'does not record twice a guest whose part is %s',
      async (_label, egressId, jobs) => {
        prisma.liveStream.findUnique.mockResolvedValue(
          live([{ egressId, status: 'RECORDING', profileId: 'co-1' }]),
        );
        sdk.listEgress.mockResolvedValue(jobs);
        await service.startCoHost('s1', 'co-1');
        expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['over', [{ status: EgressStatus.EGRESS_COMPLETE }]],
      ['unknown to the recorder', []],
    ])(
      'records a guest joining again when their last part is %s, before the check sees it',
      async (_label, jobs) => {
        prisma.liveStream.findUnique.mockResolvedValue(
          live([{ egressId: 'EG_C1', status: 'RECORDING', profileId: 'co-1' }]),
        );
        sdk.listEgress.mockResolvedValue(jobs);
        await service.startCoHost('s1', 'co-1');
        expect(sdk.listEgress).toHaveBeenCalledWith({ egressId: 'EG_C1' });
        expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              file: 'live-s1-guest-co-1-2.mp4',
            }),
          }),
        );
      },
    );

    it('records a guest while another guest is being recorded', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(
        live([{ egressId: 'EG_X1', status: 'RECORDING', profileId: 'co-2' }]),
      );
      sdk.startParticipantEgress.mockResolvedValue({ egressId: 'EG_C1' });
      await service.startCoHost('s1', 'co-1');
      expect(sdk.listEgress).not.toHaveBeenCalled();
      expect(prisma.liveRecordingPart.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            profileId: 'co-1',
            file: 'live-s1-guest-co-1-1.mp4',
          }),
        }),
      );
    });

    it('keeps no more guest parts than the most a broadcast keeps, all guests together', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(
        live(
          Array.from({ length: COHOST_PARTS_MAX }, (_, n) => ({
            status: 'DONE',
            profileId: `co-${n % 3}`,
          })),
        ),
      );
      await service.startCoHost('s1', 'co-1');
      expect(prisma.liveRecordingPart.create).not.toHaveBeenCalled();
    });

    it('records nothing when another join took the same part first', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(live());
      prisma.liveRecordingPart.create.mockRejectedValue(
        new Error('Unique constraint failed on the fields: (`file`)'),
      );
      await expect(service.startCoHost('s1', 'co-1')).resolves.toBeUndefined();
      expect(sdk.startParticipantEgress).not.toHaveBeenCalled();
    });

    it("gives the part up when the recorder refuses it, leaving the host's job", async () => {
      prisma.liveStream.findUnique.mockResolvedValue(live());
      sdk.startParticipantEgress.mockRejectedValue('busy');
      held = [{ egressId: 'EG_1' }];
      sdk.listEgress.mockResolvedValue([
        { egressId: 'EG_1' },
        { egressId: 'EG_LATE' },
      ]);
      fs.writeFileSync(raw(CO_FILE), 'raw');

      await expect(service.startCoHost('s1', 'co-1')).resolves.toBeUndefined();

      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
        where: { id: 'P_CO', status: 'RECORDING' },
        data: { status: 'FAILED', endedAt: expect.any(Date) },
      });
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_LATE']]);
      expect(fs.existsSync(raw(CO_FILE))).toBe(false);
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it('does not throw when even giving the part up fails', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(live());
      sdk.startParticipantEgress.mockRejectedValue(new Error('busy'));
      prisma.liveRecordingPart.updateMany.mockRejectedValue(new Error('down'));
      await expect(service.startCoHost('s1', 'co-1')).resolves.toBeUndefined();
    });
  });

  describe('closeRoom', () => {
    it('closes the room of the broadcast, also where recording is off', async () => {
      settings.LIVE_RECORDING_ENABLED = 'false';
      sdk.deleteRoom.mockResolvedValueOnce(undefined);

      await service.closeRoom('s1');

      expect(sdk.deleteRoom).toHaveBeenCalledWith('s1');
    });

    it('a room already gone counts as closed', async () => {
      sdk.deleteRoom.mockRejectedValueOnce(
        new ServerError('twirp', 'room not found', 404, 'not_found'),
      );

      await expect(service.closeRoom('s1')).resolves.toBeUndefined();
    });

    it('any other failure is left to the log, not to the caller', async () => {
      sdk.deleteRoom.mockRejectedValueOnce(new Error('connection refused'));

      await expect(service.closeRoom('s1')).resolves.toBeUndefined();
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

      await expect(service.closeRoomsLeftOpen(NOW)).resolves.toBe(1);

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

        await service.closeRoomsLeftOpen(NOW);

        expect(sdk.removeParticipant.mock.calls).toEqual([
          ['s1', 'ana'],
          ['s1', 'bea'],
          ['s1', 'guest-1'],
        ]);
      });

      it('is looked for among the recent blocks of who is on air', async () => {
        onAir([], ['guest-1']);
        await service.closeRoomsLeftOpen(NOW);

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

        await service.closeRoomsLeftOpen(NOW);
        expect(sdk.removeParticipant).not.toHaveBeenCalled();
      });

      it('does not keep the others from being taken out when one cannot be', async () => {
        onAir([
          ['host-1', 'ana'],
          ['host-1', 'bea'],
        ]);
        keptOut('ana', 'bea');
        sdk.removeParticipant.mockRejectedValueOnce(new Error('unreachable'));

        await expect(service.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
        expect(sdk.removeParticipant).toHaveBeenLastCalledWith('s1', 'bea');
      });

      it('asks nothing more with no live on air, and never throws', async () => {
        prisma.liveStream.findMany
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]);
        await service.closeRoomsLeftOpen(NOW);
        expect(prisma.block.findMany).not.toHaveBeenCalled();

        sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }]);
        onAir([]);
        prisma.block.findMany
          .mockReset()
          .mockRejectedValueOnce(new Error('down'));
        await expect(service.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
      });
    });

    it('reads nothing with no room open, and never throws', async () => {
      sdk.listRooms.mockResolvedValueOnce([]);
      await expect(service.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
      sdk.listRooms.mockRejectedValueOnce(new Error('unreachable'));
      await expect(service.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
      expect(prisma.liveStream.findMany).not.toHaveBeenCalled();

      sdk.listRooms.mockResolvedValueOnce([{ name: 's1' }]);
      prisma.liveStream.findMany.mockRejectedValueOnce(new Error('down'));
      await expect(service.closeRoomsLeftOpen(NOW)).resolves.toBe(0);
    });
  });

  describe('stopPublishing', () => {
    it('takes away the right to publish, leaving the participant watching', async () => {
      sdk.updateParticipant.mockResolvedValueOnce({});

      await service.stopPublishing('s1', 'guest-1');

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
        service.stopPublishing('s1', 'guest-1'),
      ).resolves.toBeUndefined();
    });

    it('any other failure is left to the log, not to the caller', async () => {
      sdk.updateParticipant.mockRejectedValueOnce(new Error('refused'));

      await expect(
        service.stopPublishing('s1', 'guest-1'),
      ).resolves.toBeUndefined();
    });
  });

  describe('removeFromRoom', () => {
    it('takes one participant out of the room', async () => {
      sdk.removeParticipant.mockResolvedValueOnce(undefined);

      await service.removeFromRoom('s1', 'cohost-1');

      expect(sdk.removeParticipant).toHaveBeenCalledWith('s1', 'cohost-1');
    });

    it('one already gone counts as taken out', async () => {
      sdk.removeParticipant.mockRejectedValueOnce(
        new ServerError('twirp', 'participant not found', 404, 'not_found'),
      );

      await expect(
        service.removeFromRoom('s1', 'cohost-1'),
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
          service.removeFromRoom('s1', 'cohost-1'),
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

        await service.removeFromRoom('s1', 'cohost-1');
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

        await service.removeFromRoom('s1', 'cohost-1');
        await vi.advanceTimersByTimeAsync(600_000);

        expect(sdk.removeParticipant).toHaveBeenCalledTimes(2);
      });

      it('gives up after the last try', async () => {
        sdk.removeParticipant.mockRejectedValue(new Error('refused'));

        await service.removeFromRoom('s1', 'cohost-1');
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
      file: HOST_FILE,
      status: 'RECORDING',
      startedAt: minutesAgo(10),
      ...over,
    });
    const coPart = (over: Record<string, unknown> = {}) => ({
      id: 'P_CO',
      role: 'COHOST',
      egressId: 'EG_C1',
      file: CO_FILE,
      status: 'RECORDING',
      startedAt: minutesAgo(5),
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
      durationMs: 90_000,
      sizeBytes: 1_000_000n,
    };

    it('does nothing where recording is off and none had begun', async () => {
      settings.LIVE_RECORDING_ENABLED = undefined;
      expect(await service.check(NOW)).toBe(0);
      expect(prisma.liveStream.findFirst).toHaveBeenCalledWith({
        where: { recordingStatus: { in: ['RECORDING', 'PROCESSING'] } },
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
      await service.check(NOW);
      // Of a broadcast still on air: it is recorded no more.
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    it('reads each running recording with its parts', async () => {
      await service.check(NOW);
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
      expect(await service.check(NOW)).toBe(0);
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
      await service.check(NOW);
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_1'], ['EG_C1']]);
    });

    it('goes on recording however long the broadcast is', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ recordingStartedAt: minutesAgo(24 * 60) }),
      ]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      await service.check(NOW);
      expect(sdk.stopEgress).not.toHaveBeenCalled();
    });

    it('stops the recordings when the disk is nearly full, the broadcasts going on', async () => {
      diskWith(2);
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      await service.check(NOW);
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    it('checks every running recording, a page after another', async () => {
      const page = Array.from({ length: 50 }, (_, i) =>
        running({ id: `a${i}`, recordingParts: [] }),
      );
      prisma.liveStream.findMany
        .mockResolvedValueOnce(page)
        .mockResolvedValueOnce([
          running({ id: 'z', status: 'ENDED', endedAt: minutesAgo(1) }),
        ]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ACTIVE } });
      await service.check(NOW);
      expect(prisma.liveStream.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { recordingStatus: 'RECORDING', id: { gt: 'a49' } },
        }),
      );
      expect(sdk.stopEgress).toHaveBeenCalledWith('EG_1');
    });

    it.each([
      ['finishes now', hostPart()],
      ['was over before', hostPart({ status: 'DONE' })],
    ])("stops the co-host's part when the host's %s", async (_label, host) => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ recordingParts: [host, coPart()] }),
      ]);
      jobs({
        EG_1: {
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [fileOf()],
        },
        EG_C1: { status: EgressStatus.EGRESS_ACTIVE },
      });
      await service.check(NOW);
      expect(sdk.stopEgress.mock.calls).toEqual([['EG_C1']]);
    });

    it('leaves a part the recorder is closing', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({ EG_1: { status: EgressStatus.EGRESS_ENDING } });
      expect(await service.check(NOW)).toBe(0);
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
      await service.check(NOW);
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
        prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
        jobs({ EG_1: { status, fileResults: [fileOf()] } });
        stored = [doneHost];

        expect(await service.check(NOW)).toBe(1);

        expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
          where: { id: 'P_HOST', status: 'RECORDING', egressId: 'EG_1' },
          data: {
            status: 'DONE',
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
            recordingDurationMs: 90_000,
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
      await service.check(NOW);
      expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            startedAt: began,
            endedAt: new Date(NOW.getTime() - 1000),
          }),
        }),
      );
    });

    it("counts every part's size, and waits while one is still recorded", async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({});
      stored = [
        doneHost,
        { role: 'COHOST', file: CO_FILE, status: 'DONE', sizeBytes: 500n },
        { role: 'COHOST', file: 'x', status: 'DONE', sizeBytes: null },
        { role: 'COHOST', file: 'y', status: 'FAILED', sizeBytes: 7n },
      ];
      await service.check(NOW);
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ recordingSizeBytes: 1_000_500n }),
        }),
      );

      prisma.liveStream.updateMany.mockClear();
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      stored = [doneHost, { role: 'COHOST', status: 'RECORDING' }];
      await service.check(NOW);
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it('still counts the recording finished when its replay cannot be asked for now', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({});
      stored = [doneHost];
      replays.enqueue.mockRejectedValue(new Error('redis down'));
      expect(await service.check(NOW)).toBe(1);
    });

    it('counts nothing when another server finished it first', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({});
      stored = [doneHost];
      prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });
      expect(await service.check(NOW)).toBe(0);
      expect(replays.enqueue).not.toHaveBeenCalled();
    });

    it('marks failed a recording whose replay was lost', async () => {
      prisma.liveStream.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 's7' }]);
      replays.recover.mockResolvedValueOnce('failed');
      await service.check(NOW);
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
      await service.check(NOW);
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
      await service.check(NOW);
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
      ['a file of another name', [fileOf({ filename: '/out/other.mp4' })]],
    ])('gives up a finished part with %s', async (_label, files) => {
      prisma.liveStream.findMany.mockResolvedValueOnce([running()]);
      jobs({
        EG_1: { status: EgressStatus.EGRESS_COMPLETE, fileResults: files },
      });
      await service.check(NOW);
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
        await service.check(NOW);
        expect(prisma.liveRecordingPart.updateMany).toHaveBeenCalledWith({
          where: { id: 'P_HOST', status: 'RECORDING', egressId: 'EG_1' },
          data: { status: 'FAILED', endedAt: expect.any(Date) },
        });
      },
    );

    it("gives the recording up when the host's part holds no file, and deletes the co-host's", async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ recordingParts: [] }),
      ]);
      stored = [
        { role: 'HOST', file: HOST_FILE, status: 'FAILED' },
        { role: 'COHOST', file: CO_FILE, status: 'DONE' },
      ];
      fs.writeFileSync(raw(CO_FILE), 'raw');

      expect(await service.check(NOW)).toBe(0);

      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
        where: { id: 's1', recordingStatus: 'RECORDING' },
        data: { recordingStatus: 'FAILED' },
      });
      expect(fs.existsSync(raw(CO_FILE))).toBe(false);
    });

    it('leaves the files when another server gave the recording up first', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running({ recordingParts: [] }),
      ]);
      stored = [{ role: 'COHOST', file: CO_FILE, status: 'DONE' }];
      prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });
      fs.writeFileSync(raw(CO_FILE), 'raw');
      await service.check(NOW);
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
      sdk.listEgress.mockResolvedValue([{ egressId: 'EG_LATE' }]);
      fs.writeFileSync(raw(HOST_FILE), 'raw');
      fs.writeFileSync(raw(CO_FILE), 'raw');
      // s2's part was given up by another server first.
      prisma.liveRecordingPart.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      await service.check(NOW);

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

    it('gives up a part the recorder no longer knows, an hour after the broadcast', async () => {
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
      await service.check(NOW);
      const given = prisma.liveRecordingPart.updateMany.mock.calls.map(
        ([args]) => (args as { where: { id: string } }).where.id,
      );
      expect(given).toEqual(['P_HOST']);
    });

    it('never runs two checks at once on one server', async () => {
      let release: (rows: unknown[]) => void = () => {};
      prisma.liveStream.findMany.mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const first = service.check(NOW);
      expect(await service.check(NOW)).toBe(0);
      await vi.waitFor(() =>
        expect(prisma.liveStream.findMany).toHaveBeenCalledTimes(1),
      );
      release([]);
      await first;
      await service.check(NOW);
      // Two reads a check: the running recordings, then those waiting.
      expect(prisma.liveStream.findMany).toHaveBeenCalledTimes(4);
    });

    it('goes on with the others when one cannot be checked', async () => {
      prisma.liveStream.findMany.mockResolvedValueOnce([
        running(),
        running({ id: 's2', recordingParts: [hostPart({ egressId: 'EG_2' })] }),
      ]);
      sdk.listEgress
        .mockRejectedValueOnce('unreachable')
        .mockResolvedValueOnce([{ status: EgressStatus.EGRESS_ACTIVE }]);
      stored = [doneHost];
      const warn = warnings();
      expect(await service.check(NOW)).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('never throws out of the schedule', async () => {
      prisma.liveStream.findMany.mockRejectedValue(new Error('db down'));
      await expect(service.check()).resolves.toBe(0);
    });
  });
});
