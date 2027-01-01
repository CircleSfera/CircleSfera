import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LiveGateway } from '../socket/live.gateway.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { LiveService } from './live.service.js';
import { listedForViewer } from './live-audience.js';
import { LiveBlocksService } from './live-blocks.service.js';
import { LiveGuestsService } from './live-guests.service.js';
import { LiveKitTokenService } from './live-kit-token.service.js';
import { LiveRoomsService } from './live-rooms.service.js';
import { LiveViewingService } from './live-viewing.service.js';
import { LiveRecordingService } from './recording/live-recording.service.js';

// Loosely typed, as each test answers in its own shape.
type AnyFn = (...args: any[]) => any;
type GuestStatus = 'INVITED' | 'ON_AIR' | 'DECLINED' | 'LEFT' | 'REMOVED';
interface GuestRow {
  streamId: string;
  profileId: string;
  status: GuestStatus;
  invitedAt: Date;
  joinedAt: Date | null;
  endedAt: Date | null;
  toldRecorded?: boolean;
  wasOnAir?: boolean;
}

// The guests of lives, kept as the table would: rows matched on their own
// fields (a filter on a relation is left to each test).
let guests: GuestRow[] = [];
// The blocks between Profiles, as [blocker, blocked].
let blocks: [string, string][] = [];
const fits = (value: string, wanted: unknown) =>
  wanted && typeof wanted === 'object' && 'in' in wanted
    ? (wanted.in as string[]).includes(value)
    : value === wanted;
const blockFindFirst = async ({
  where,
}: {
  where: { OR: { blockerId: unknown; blockedId: unknown }[] };
}) =>
  blocks.some(([blocker, blocked]) =>
    where.OR.some(
      (side) => fits(blocker, side.blockerId) && fits(blocked, side.blockedId),
    ),
  )
    ? { id: 'b' }
    : null;
const blockFindMany = async ({
  where,
}: {
  where: { OR: [{ blockerId: string }, { blockedId: string }] };
}) =>
  blocks
    .filter(
      ([blocker, blocked]) =>
        blocker === where.OR[0].blockerId || blocked === where.OR[1].blockedId,
    )
    .map(([blockerId, blockedId]) => ({ blockerId, blockedId }));
const seedGuest = (
  streamId: string,
  profileId: string,
  status: GuestStatus,
  over: Partial<GuestRow> = {},
) => {
  guests.push({
    streamId,
    profileId,
    status,
    invitedAt: new Date(0),
    joinedAt: status === 'ON_AIR' ? new Date(0) : null,
    endedAt: null,
    ...over,
  });
};
const statusOf = (streamId: string, profileId: string) =>
  guests.find((row) => row.streamId === streamId && row.profileId === profileId)
    ?.status;
const matches = (row: GuestRow, where: Record<string, unknown> = {}) =>
  (['streamId', 'profileId', 'status'] as const).every((field) => {
    const wanted = where[field];
    if (wanted === undefined) return true;
    if (wanted && typeof wanted === 'object' && 'in' in wanted) {
      return (wanted.in as string[]).includes(row[field]);
    }
    return row[field] === wanted;
  });
const byKey = (key: { streamId: string; profileId: string }) =>
  guests.find(
    (row) => row.streamId === key.streamId && row.profileId === key.profileId,
  );
const withProfile = (row: GuestRow) => ({
  ...row,
  profile: { username: `${row.profileId}_name`, avatar: null },
});
const liveGuestFindUnique = async ({
  where,
}: {
  where: { streamId_profileId: { streamId: string; profileId: string } };
}) => {
  const row = byKey(where.streamId_profileId);
  return row ? withProfile(row) : null;
};

describe('LiveService', () => {
  let service: LiveService;
  let viewing: LiveViewingService;
  let guestsOf: LiveGuestsService;
  let blocking: LiveBlocksService;

  const mockServer = {
    to: vi.fn().mockReturnThis(),
    emit: vi.fn(),
  };

  const mockGateway = {
    server: mockServer,
    // Whether they were in the live's room, those in it being told.
    leaveLiveRoom: vi.fn(async () => true),
  };
  // Lets the work started without being waited for run to its end.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  const mockPrismaService = {
    user: { findMany: vi.fn().mockResolvedValue([]) },
    block: {
      findFirst: vi.fn<AnyFn>(blockFindFirst),
      findMany: vi.fn<AnyFn>(blockFindMany),
    },
    closeFriend: { findUnique: vi.fn().mockResolvedValue(null) },
    liveStream: {
      updateMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn<AnyFn>(async () => []),
    },
    liveGuest: {
      findMany: vi.fn<AnyFn>(
        async ({ where }: { where: Record<string, unknown> }) =>
          guests.filter((row) => matches(row, where)).map(withProfile),
      ),
      findFirst: vi.fn<AnyFn>(
        async ({ where }: { where: Record<string, unknown> }) =>
          guests.find((row) => matches(row, where)) ?? null,
      ),
      findUnique: vi.fn<AnyFn>(liveGuestFindUnique),
      updateMany: vi.fn<AnyFn>(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Partial<GuestRow>;
        }) => {
          const hit = guests.filter((row) => matches(row, where));
          for (const row of hit) Object.assign(row, data);
          return { count: hit.length };
        },
      ),
      update: vi.fn<AnyFn>(
        async ({
          where,
          data,
        }: {
          where: {
            streamId_profileId: { streamId: string; profileId: string };
          };
          data: Partial<GuestRow>;
        }) => Object.assign(byKey(where.streamId_profileId) as GuestRow, data),
      ),
      upsert: vi.fn<AnyFn>(
        async ({
          where,
          create,
          update,
        }: {
          where: {
            streamId_profileId: { streamId: string; profileId: string };
          };
          create: GuestRow;
          update: Partial<GuestRow>;
        }) => {
          const row = byKey(where.streamId_profileId);
          if (row) return Object.assign(row, update);
          const made: GuestRow = { ...create };
          guests.push(made);
          return made;
        },
      ),
    },
    scheduledLive: {
      findFirst: vi.fn<AnyFn>(async () => null),
      updateMany: vi.fn<AnyFn>(async () => ({ count: 1 })),
    },
    $queryRaw: vi.fn<AnyFn>(async () => []),
    profile: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn<AnyFn>(
        async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id, userId: `user-of-${id}` })),
      ),
    },
    $transaction: vi.fn((fn) => fn(mockPrismaService)),
  };

  const mockRecording = {
    isEnabled: vi.fn(() => true),
    place: vi.fn<AnyFn>(async () => 'RECORDING'),
    stop: vi.fn(async () => undefined),
    stopCoHost: vi.fn(async () => undefined),
    closeRoom: vi.fn(async () => undefined),
    removeFromRoom: vi.fn(async () => undefined),
    stopPublishing: vi.fn(async () => undefined),
  };

  const mockConfigService = {
    get: vi.fn((key: string) => {
      if (key === 'LIVEKIT_API_KEY') return 'test_key';
      if (key === 'LIVEKIT_API_SECRET')
        return 'test_secret_32_bytes_long_key_mock_secret!';
      if (key === 'NODE_ENV') return 'test';
      return null;
    }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LiveService,
        LiveViewingService,
        LiveGuestsService,
        LiveBlocksService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: LiveGateway, useValue: mockGateway },
        {
          provide: SystemSettingsService,
          useValue: { isEnabled: vi.fn(async () => true) },
        },
        { provide: LiveRecordingService, useValue: mockRecording },
        { provide: LiveRoomsService, useValue: mockRecording },
        {
          provide: LiveKitTokenService,
          useValue: new LiveKitTokenService(
            mockConfigService as unknown as ConfigService,
          ),
        },
      ],
    }).compile();

    service = module.get<LiveService>(LiveService);
    viewing = module.get(LiveViewingService);
    guestsOf = module.get(LiveGuestsService);
    blocking = module.get(LiveBlocksService);
    vi.clearAllMocks();
    mockServer.to.mockReturnThis();
    guests = [];
    blocks = [];
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('startStream', () => {
    it('should end existing streams and create a new stream with token', async () => {
      const mockStream = {
        id: 'stream-1',
        hostId: 'user-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        title: 'Test Stream',
      };
      mockPrismaService.liveStream.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.liveStream.create.mockResolvedValue(mockStream);

      const result = await service.startStream(
        'user-1',
        'Test Stream',
        undefined,
        undefined,
        true,
      );

      expect(mockPrismaService.liveStream.updateMany).toHaveBeenCalledWith({
        where: { hostId: 'user-1', status: 'LIVE' },
        data: { status: 'ENDED', endedAt: expect.any(Date) },
      });
      // No live was replaced: no guests to end.
      expect(mockPrismaService.liveGuest.updateMany).not.toHaveBeenCalled();
      expect(result.stream).toEqual(mockStream);
      expect(typeof result.token).toBe('string');
      expect(mockRecording.place).toHaveBeenCalledWith('stream-1');
      expect(result.recording).toBe('RECORDING');
    });
  });

  describe('going live from a scheduled live', () => {
    beforeEach(() => {
      mockPrismaService.liveStream.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.liveStream.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'stream-9',
          ...data,
        }),
      );
    });

    it("takes the scheduled live's title and audience, and marks it started with the new live", async () => {
      mockPrismaService.scheduledLive.findFirst.mockResolvedValueOnce({
        title: 'Ensayo',
        audience: 'CLOSE_FRIENDS',
      });

      const result = await service.startStream(
        'host-1',
        'other title',
        'EVERYONE',
        'sl-1',
      );

      expect(mockPrismaService.scheduledLive.findFirst).toHaveBeenCalledWith({
        where: { id: 'sl-1', hostId: 'host-1', status: 'SCHEDULED' },
        select: { title: true, audience: true },
      });
      expect(mockPrismaService.liveStream.create).toHaveBeenCalledWith({
        data: {
          hostId: 'host-1',
          title: 'Ensayo',
          audience: 'CLOSE_FRIENDS',
          status: 'LIVE',
        },
        select: expect.any(Object),
      });
      expect(mockPrismaService.scheduledLive.updateMany).toHaveBeenCalledWith({
        where: { id: 'sl-1', status: 'SCHEDULED' },
        data: { status: 'STARTED', liveStreamId: 'stream-9' },
      });
      expect(result.stream).toMatchObject({ id: 'stream-9', title: 'Ensayo' });
    });

    it("answers not found for another host's scheduled live, or one no longer upcoming, and starts nothing", async () => {
      mockPrismaService.scheduledLive.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.startStream('host-1', undefined, undefined, 'sl-1'),
      ).rejects.toMatchObject({ errorCode: 'SCHEDULED_LIVE_NOT_FOUND' });
      expect(mockPrismaService.liveStream.create).not.toHaveBeenCalled();
      expect(mockRecording.place).not.toHaveBeenCalled();
    });

    it('starts no live when the scheduled live was started or cancelled at the same time', async () => {
      mockPrismaService.scheduledLive.findFirst.mockResolvedValueOnce({
        title: 'Ensayo',
        audience: 'EVERYONE',
      });
      mockPrismaService.scheduledLive.updateMany.mockResolvedValueOnce({
        count: 0,
      });

      await expect(
        service.startStream('host-1', undefined, undefined, 'sl-1'),
      ).rejects.toMatchObject({ errorCode: 'SCHEDULED_LIVE_NOT_FOUND' });
      // Thrown within the transaction: the live made is undone with it.
      expect(mockRecording.place).not.toHaveBeenCalled();
    });

    it('a live not started from a schedule touches none', async () => {
      await service.startStream('host-1', 'x');

      expect(mockPrismaService.scheduledLive.findFirst).not.toHaveBeenCalled();
      expect(mockPrismaService.scheduledLive.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('who a live is for', () => {
    const shown = {
      isAccountBanned: false,
      suspendedUntil: null,
      user: { isActive: true, deactivatedAt: null },
    };

    it('keeps the audience chosen, and records any live but a practice', async () => {
      for (const audience of [
        'EVERYONE',
        'CLOSE_FRIENDS',
        'PRACTICE',
      ] as const) {
        mockRecording.place.mockClear();
        mockPrismaService.liveStream.create.mockResolvedValue({
          id: `s-${audience}`,
          hostId: 'host-1',
          audience,
        });

        await service.startStream('host-1', 'x', audience, undefined, true);

        expect(mockPrismaService.liveStream.create).toHaveBeenLastCalledWith({
          data: expect.objectContaining({ audience }),
          select: expect.any(Object),
        });
        expect(mockRecording.place).toHaveBeenCalledTimes(
          audience === 'PRACTICE' ? 0 : 1,
        );
      }
    });

    it('tells the host when the live could not be recorded', async () => {
      mockPrismaService.liveStream.create.mockResolvedValue({ id: 's-full' });
      mockRecording.place.mockResolvedValueOnce('FAILED');

      const result = await service.startStream(
        'host-1',
        'x',
        undefined,
        undefined,
        true,
      );

      expect(result.recording).toBe('FAILED');
    });

    it('records nobody whose app did not tell them', async () => {
      mockPrismaService.liveStream.create.mockResolvedValue({ id: 's-old' });
      mockRecording.place.mockClear();

      const result = await service.startStream('host-1', 'x');

      expect(result.recording).toBe('OFF');
      expect(mockRecording.place).not.toHaveBeenCalled();
    });

    it('a practice says it is not recorded', async () => {
      mockPrismaService.liveStream.create.mockResolvedValue({ id: 's-p' });

      const result = await service.startStream(
        'host-1',
        'x',
        'PRACTICE',
        undefined,
        true,
      );

      expect(result.recording).toBe('OFF');
    });

    it('is for everyone when not chosen', async () => {
      mockPrismaService.liveStream.create.mockResolvedValue({ id: 's' });

      await service.startStream('host-1', 'x');

      expect(mockPrismaService.liveStream.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ audience: 'EVERYONE' }),
        select: expect.any(Object),
      });
    });

    it('gives no token and no page to whoever it is not for, as if it did not exist', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        hostId: 'host-1',
        status: 'LIVE',
        audience: 'CLOSE_FRIENDS',
        host: shown,
        guests: [],
      });
      mockPrismaService.closeFriend.findUnique.mockResolvedValue(null);

      await expect(
        service.getViewerToken('stream-1', 'outsider'),
      ).rejects.toThrow(AppException);
      await expect(viewing.getStream('stream-1', 'outsider')).rejects.toThrow(
        AppException,
      );

      mockPrismaService.closeFriend.findUnique.mockResolvedValue({ id: 'cf' });
      await expect(
        service.getViewerToken('stream-1', 'friend'),
      ).resolves.toHaveProperty('token');
    });

    it('lists only lives that are for the viewer', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([]);

      await viewing.getActiveStreams('viewer-1');

      const [args] =
        mockPrismaService.liveStream.findMany.mock.calls.at(-1) ?? [];
      expect(args.where.AND).toEqual([listedForViewer('viewer-1')]);
    });
  });

  describe('getViewerToken', () => {
    it('should throw NotFoundException if stream does not exist or is ended', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue(null);

      await expect(
        service.getViewerToken('stream-invalid', 'user-2'),
      ).rejects.toThrow(AppException);
    });

    it('should return viewer token for an active live stream', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        host: {
          isAccountBanned: false,
          suspendedUntil: null,
          user: { isActive: true, deactivatedAt: null },
        },
      });

      const result = await service.getViewerToken('stream-1', 'profile-2');
      expect(typeof result.token).toBe('string');
      // The Profile watching is its identity in the room, may not publish.
      const grant = JSON.parse(
        Buffer.from(result.token.split('.')[1], 'base64url').toString(),
      );
      expect(grant.sub).toBe('profile-2');
      expect(grant.video).toMatchObject({
        room: 'stream-1',
        canPublish: false,
      });
    });

    it('refuses a session with no Profile, as a live not found', async () => {
      await expect(
        service.getViewerToken('stream-1', ''),
      ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
      expect(mockPrismaService.liveStream.findUnique).not.toHaveBeenCalled();
    });

    it('refuses the host a token to watch their own live, which would take their place on air', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        hostId: 'host-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        host: {
          isAccountBanned: false,
          suspendedUntil: null,
          user: { isActive: true, deactivatedAt: null },
        },
      });

      await expect(
        service.getViewerToken('stream-1', 'host-1'),
      ).rejects.toMatchObject({ errorCode: 'ALREADY_ON_AIR' });
    });

    it('answers the host of a live that ended as for any live that ended', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        hostId: 'host-1',
        status: 'ENDED',
        audience: 'EVERYONE',
        host: {
          isAccountBanned: false,
          suspendedUntil: null,
          user: { isActive: true, deactivatedAt: null },
        },
      });

      await expect(
        service.getViewerToken('stream-1', 'host-1'),
      ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
    });

    it('refuses a token to a viewer in a block relation with the host', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        hostId: 'host-1',
        host: {
          isAccountBanned: false,
          suspendedUntil: null,
          user: { isActive: true, deactivatedAt: null },
        },
      });
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      await expect(
        service.getViewerToken('stream-1', 'viewer-1'),
      ).rejects.toThrow(AppException);
    });

    it.each([
      ['banned', { isAccountBanned: true }],
      ['suspended', { suspendedUntil: new Date(Date.now() + 3600_000) }],
      [
        'with a closed account',
        { user: { isActive: false, deactivatedAt: null } },
      ],
      [
        'with a deactivated account',
        { user: { isActive: true, deactivatedAt: new Date() } },
      ],
    ])('refuses a token to the stream of a host %s', async (_, over) => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        hostId: 'host-1',
        host: {
          isAccountBanned: false,
          suspendedUntil: null,
          user: { isActive: true, deactivatedAt: null },
          ...over,
        },
      });

      await expect(
        service.getViewerToken('stream-1', 'viewer-1'),
      ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
    });

    it('gives a token again once a suspension has ended', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        hostId: 'host-1',
        host: {
          isAccountBanned: false,
          suspendedUntil: new Date(Date.now() - 1000),
          user: { isActive: true, deactivatedAt: null },
        },
      });

      await expect(
        service.getViewerToken('stream-1', 'viewer-1'),
      ).resolves.toHaveProperty('token');
    });

    it('refuses every token while live streams are switched off', async () => {
      const settings = (service as any).systemSettings;
      settings.isEnabled.mockResolvedValueOnce(false);

      await expect(
        service.getViewerToken('stream-1', 'viewer-1'),
      ).rejects.toThrow('LIVE_STREAMS_DISABLED');
      expect(mockPrismaService.liveStream.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('endStream', () => {
    it('ends each live stream, sets no replay address and stops its recording', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([
        { id: 'stream-1', hostId: 'user-1', hlsUrl: null },
      ]);
      mockPrismaService.liveStream.update.mockResolvedValue({
        id: 'stream-1',
        status: 'ENDED',
      });

      const result = await service.endStream('user-1');
      expect(mockPrismaService.liveStream.update).toHaveBeenCalledWith({
        where: { id: 'stream-1' },
        data: { status: 'ENDED', endedAt: expect.any(Date) },
      });
      expect(mockRecording.stop).toHaveBeenCalledWith('stream-1');
      expect(result).toEqual({ success: true, endedCount: 1 });
    });

    // A guest left in the room goes on broadcasting, and whoever watches is
    // never told that it ended.
    it('closes the room once the live is marked ended', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([
        { id: 'stream-1' },
      ]);

      await service.endStream('user-1');

      expect(mockRecording.closeRoom).toHaveBeenCalledWith('stream-1');
      expect(
        mockPrismaService.liveStream.update.mock.invocationCallOrder.at(-1),
      ).toBeLessThan(mockRecording.closeRoom.mock.invocationCallOrder[0]);
    });

    it('ends only the live the app names, among those of the host', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([]);

      await service.endStream('user-1', 'stream-old');

      expect(mockPrismaService.liveStream.findMany).toHaveBeenLastCalledWith({
        where: { hostId: 'user-1', status: 'LIVE', id: 'stream-old' },
        select: { id: true },
      });
      expect(mockRecording.closeRoom).not.toHaveBeenCalled();
    });
  });

  describe('getActiveStreams', () => {
    it('should return active streams with host.profile for the feed', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([
        {
          id: 'stream-1',
          status: 'LIVE',
          audience: 'EVERYONE',
          host: { id: 'host-profile-1', username: 'alice', avatar: null },
          guests: [],
        },
      ]);

      const result = await viewing.getActiveStreams();
      expect(result).toEqual([
        {
          id: 'stream-1',
          status: 'LIVE',
          audience: 'EVERYONE',
          host: {
            id: 'host-profile-1',
            profile: { username: 'alice', avatar: null },
          },
          guests: [],
          coHostId: null,
          coHost: null,
        },
      ]);
    });
  });

  describe('which streams are shown', () => {
    const shownHost = {
      id: 'host-1',
      username: 'alice',
      avatar: null,
      isAccountBanned: false,
      suspendedUntil: null,
      user: { isActive: true, deactivatedAt: null },
    };

    it('lists only streams of hosts that are not banned, suspended or closed', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([]);

      await viewing.getActiveStreams();

      const [args] =
        mockPrismaService.liveStream.findMany.mock.calls.at(-1) ?? [];
      const where = args.where;
      expect(where.status).toBe('LIVE');
      expect(where.host.AND[0]).toEqual({
        isAccountBanned: false,
        OR: [
          { suspendedUntil: null },
          { suspendedUntil: { lt: expect.any(Date) } },
        ],
        user: { isActive: true, deactivatedAt: null },
      });
    });

    it("shows a stream of a host that may be seen, without the host's account state", async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        hostId: 'host-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        host: shownHost,
        guests: [],
      });

      const stream = await viewing.getStream('stream-1', 'viewer-1');

      expect(stream.host).toEqual({
        id: 'host-1',
        profile: { username: 'alice', avatar: null },
      });
      expect(stream.coHost).toBeNull();
      expect(stream.guests).toEqual([]);
    });

    it('a stream of a banned host is not found', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'stream-1',
        hostId: 'host-1',
        status: 'LIVE',
        audience: 'EVERYONE',
        host: { ...shownHost, isAccountBanned: true },
        guests: [],
      });

      await expect(
        viewing.getStream('stream-1', 'viewer-1'),
      ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
    });

    it('a stream that does not exist is not found', async () => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue(null);

      await expect(
        viewing.getStream('stream-1', 'viewer-1'),
      ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
    });
  });

  describe('when a host is sanctioned', () => {
    const live = (host: Record<string, unknown>, id = 'stream-1') => ({
      id,
      host: {
        isAccountBanned: false,
        suspendedUntil: null,
        user: { isRootBanned: false },
        ...host,
      },
    });

    it("a banned host's broadcast ends as ended by staff and its room is closed", async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
        live({ isAccountBanned: true }),
      ]);

      await service.endBroadcastsOfSanctionedHost({
        userId: 'user-1',
        reason: 'Account banned by administration',
      });

      const [args] = mockPrismaService.liveStream.findMany.mock.calls[0] ?? [];
      expect(args.where.status).toBe('LIVE');
      expect(args.where.host.userId).toBe('user-1');
      expect(args.where.host.NOT).toMatchObject({ isAccountBanned: false });
      expect(mockPrismaService.liveStream.update).toHaveBeenCalledWith({
        where: { id: 'stream-1' },
        data: {
          status: 'ENDED',
          endedAt: expect.any(Date),
          endedByStaff: true,
        },
      });
      expect(mockRecording.stop).toHaveBeenCalledWith('stream-1');
      expect(mockRecording.closeRoom).toHaveBeenCalledWith('stream-1');
    });

    it("a suspended host's broadcast also ends as ended by staff", async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
        live({ suspendedUntil: new Date(Date.now() + 3600_000) }),
      ]);

      await service.endBroadcastsOfSanctionedHost({ userId: 'user-1' });

      expect(mockPrismaService.liveStream.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ endedByStaff: true }),
        }),
      );
    });

    it('an account closed or being deleted ends the broadcast as the host would, keeping its replay', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([live({})]);

      await service.endBroadcastsOfSanctionedHost({
        userId: 'user-1',
        reason: 'Account scheduled for deletion',
      });

      expect(mockPrismaService.liveStream.update).toHaveBeenCalledWith({
        where: { id: 'stream-1' },
        data: {
          status: 'ENDED',
          endedAt: expect.any(Date),
          endedByStaff: false,
        },
      });
      expect(mockRecording.closeRoom).toHaveBeenCalledWith('stream-1');
    });

    it('a sanctioned guest is removed from every live where it has a place, which go on', async () => {
      const emit = mockServer.emit;
      seedGuest('stream-2', 'guest-1', 'ON_AIR');
      seedGuest('stream-3', 'guest-1', 'INVITED');
      seedGuest('stream-2', 'guest-2', 'ON_AIR');
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([]);
      mockPrismaService.liveGuest.findMany.mockImplementationOnce(async () =>
        guests
          .filter((row) => row.profileId === 'guest-1')
          .map(({ streamId, profileId }) => ({ streamId, profileId })),
      );

      await service.endBroadcastsOfSanctionedHost({
        userId: 'user-1',
        profileId: 'guest-1',
        scope: 'profile',
      });

      const [args] = mockPrismaService.liveGuest.findMany.mock.calls[0] ?? [];
      expect(args.where).toEqual({
        status: { in: ['INVITED', 'ON_AIR'] },
        profile: expect.objectContaining({ id: 'guest-1' }),
        stream: { status: 'LIVE' },
      });
      expect(statusOf('stream-2', 'guest-1')).toBe('REMOVED');
      expect(statusOf('stream-3', 'guest-1')).toBe('REMOVED');
      // The other guest stays on air.
      expect(statusOf('stream-2', 'guest-2')).toBe('ON_AIR');
      // Only the guest who was on air is taken out of the room: a
      // sanctioned guest is disconnected, not left watching.
      expect(mockRecording.stopPublishing).not.toHaveBeenCalled();
      expect(mockRecording.stopCoHost.mock.calls).toEqual([
        ['stream-2', 'guest-1'],
      ]);
      expect(mockRecording.removeFromRoom.mock.calls).toEqual([
        ['stream-2', 'guest-1'],
      ]);
      expect(mockRecording.closeRoom).not.toHaveBeenCalled();
      expect(mockServer.to).toHaveBeenCalledWith('user:guest-1');
      expect(emit).toHaveBeenCalledWith('live:guest_removed', {
        streamId: 'stream-2',
      });
      expect(emit).toHaveBeenCalledWith('live:cohost_removed', {
        streamId: 'stream-2',
      });
      // Told before being taken out of the room.
      const told = emit.mock.calls.findIndex(
        ([name]: unknown[]) => name === 'live:guest_removed',
      );
      expect(emit.mock.invocationCallOrder[told]).toBeLessThan(
        mockRecording.removeFromRoom.mock.invocationCallOrder[0],
      );
      // Another guest is still on air there: installed apps are shown them
      // as the co-host instead of being told the co-host left.
      expect(emit).toHaveBeenCalledWith('live:cohost_joined', {
        coHostId: 'guest-2',
        coHostUsername: 'guest-2_name',
      });
      expect(
        emit.mock.calls.filter(
          ([name]: unknown[]) => name === 'live:cohost_left',
        ),
      ).toEqual([]);
    });

    it('a ban of the whole account ends the broadcast as ended by staff', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
        live({ user: { isRootBanned: true } }),
      ]);

      await service.endBroadcastsOfSanctionedHost({
        userId: 'user-1',
        reason: 'Account banned by administration',
      });

      const [args] = mockPrismaService.liveStream.findMany.mock.calls[0] ?? [];
      expect(args.select.host.select.user).toEqual({
        select: { isRootBanned: true },
      });
      expect(mockPrismaService.liveStream.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ endedByStaff: true }),
        }),
      );
    });

    it("the guests of a sanctioned host's broadcast are out of it", async () => {
      seedGuest('stream-1', 'guest-1', 'ON_AIR');
      seedGuest('stream-1', 'guest-2', 'DECLINED');
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
        live({ isAccountBanned: true }),
      ]);
      mockPrismaService.liveGuest.findMany.mockResolvedValueOnce([]);

      await service.endBroadcastsOfSanctionedHost({ userId: 'user-1' });

      expect(statusOf('stream-1', 'guest-1')).toBe('LEFT');
      expect(statusOf('stream-1', 'guest-2')).toBe('DECLINED');
    });

    it('leaves a guest who left meanwhile as they are', async () => {
      seedGuest('stream-2', 'guest-1', 'ON_AIR');
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([]);
      mockPrismaService.liveGuest.findMany.mockResolvedValueOnce([
        { streamId: 'stream-2', profileId: 'guest-1' },
      ]);
      mockPrismaService.liveGuest.updateMany.mockResolvedValueOnce({
        count: 0,
      });

      await service.endBroadcastsOfSanctionedHost({
        userId: 'user-1',
        profileId: 'guest-1',
        scope: 'profile',
      });

      expect(mockRecording.stopCoHost).not.toHaveBeenCalled();
      expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
    });

    it('one broadcast that fails to end leaves the others to end, and guests are still taken off', async () => {
      seedGuest('stream-c', 'guest-1', 'ON_AIR');
      seedGuest('stream-d', 'guest-1', 'ON_AIR');
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
        live({ isAccountBanned: true }, 'stream-a'),
        live({ isAccountBanned: true }, 'stream-b'),
      ]);
      mockPrismaService.liveGuest.findMany.mockResolvedValueOnce([
        { streamId: 'stream-c', profileId: 'guest-1' },
        { streamId: 'stream-d', profileId: 'guest-1' },
      ]);
      mockPrismaService.liveStream.update.mockRejectedValueOnce(
        new Error('db busy'),
      );
      mockRecording.removeFromRoom.mockRejectedValueOnce(new Error('down'));

      await service.endBroadcastsOfSanctionedHost({ userId: 'user-1' });

      expect(mockRecording.closeRoom).toHaveBeenCalledTimes(1);
      expect(mockRecording.closeRoom).toHaveBeenCalledWith('stream-b');
      expect(mockRecording.removeFromRoom.mock.calls).toEqual([
        ['stream-c', 'guest-1'],
        ['stream-d', 'guest-1'],
      ]);
    });

    it('takes a guest out of the video without waiting for the recorder', async () => {
      seedGuest('stream-c', 'guest-1', 'ON_AIR');
      mockPrismaService.liveStream.findMany.mockResolvedValueOnce([]);
      mockPrismaService.liveGuest.findMany.mockResolvedValueOnce([
        { streamId: 'stream-c', profileId: 'guest-1' },
      ]);
      // It takes its time to close the file.
      mockRecording.stopCoHost.mockReturnValueOnce(
        new Promise(() => undefined),
      );

      await service.endBroadcastsOfSanctionedHost({ userId: 'user-1' });

      expect(mockRecording.removeFromRoom).toHaveBeenCalledTimes(1);
      expect(
        mockRecording.removeFromRoom.mock.invocationCallOrder[0],
      ).toBeLessThan(mockRecording.stopCoHost.mock.invocationCallOrder[0]);
    });

    it("for a sanction of one Profile, looks only at that Profile's broadcasts", async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([]);

      await service.endBroadcastsOfSanctionedHost({
        userId: 'user-1',
        profileId: 'host-1',
        scope: 'profile',
      });

      const [args] = mockPrismaService.liveStream.findMany.mock.calls[0] ?? [];
      expect(args.where.host.id).toBe('host-1');
      expect(args.where.host.userId).toBeUndefined();
      expect(mockRecording.closeRoom).not.toHaveBeenCalled();
    });

    it('a failure is logged and does not reach the one who ended the sessions', async () => {
      mockPrismaService.liveStream.findMany.mockRejectedValueOnce(
        new Error('db down'),
      );

      await expect(
        service.endBroadcastsOfSanctionedHost({ userId: 'user-1' }),
      ).resolves.toBeUndefined();
    });
  });

  describe('while live streams are switched off', () => {
    it('nobody is invited to be a guest, and no invitation is accepted', async () => {
      const settings = (service as any).systemSettings;
      settings.isEnabled.mockResolvedValue(false);

      await expect(
        guestsOf.inviteGuest('stream-1', 'host-1', { profileId: 'p2' }),
      ).rejects.toThrow('LIVE_STREAMS_DISABLED');
      await expect(
        guestsOf.acceptGuestInvite('stream-1', 'p2'),
      ).rejects.toThrow('LIVE_STREAMS_DISABLED');
      expect(mockPrismaService.liveStream.findUnique).not.toHaveBeenCalled();

      settings.isEnabled.mockResolvedValue(true);
    });
  });

  describe('guests', () => {
    const HOST = 'host-profile-1';
    const onAirLive = (over: Record<string, unknown> = {}) => ({
      id: 'stream-1',
      hostId: HOST,
      status: 'LIVE',
      title: 'Live!',
      recordingStatus: 'RECORDING',
      ...over,
    });
    // The invitee is the Profile named; the host is found too.
    const profilesFound = (inviteeId: string | null) => {
      mockPrismaService.profile.findFirst.mockResolvedValue(
        inviteeId ? { id: inviteeId, username: `${inviteeId}_name` } : null,
      );
      mockPrismaService.profile.findUnique.mockImplementation(
        async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          username: `${where.id}_name`,
          avatar: null,
        }),
      );
    };
    const emitted = (event: string) =>
      mockServer.emit.mock.calls.filter(([name]: unknown[]) => name === event);

    beforeEach(() => {
      mockPrismaService.liveStream.findUnique.mockResolvedValue(onAirLive());
    });

    describe('a block made just before the live is locked', () => {
      // What anyone reads from then on has it.
      beforeEach(() => {
        mockPrismaService.$queryRaw.mockImplementationOnce(async () => {
          blocks = [[HOST, 'ana']];
          return [];
        });
      });

      it('is seen by an invite', async () => {
        profilesFound('ana');

        await expect(
          guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' }),
        ).rejects.toMatchObject({ errorCode: 'USER_NOT_FOUND' });
        expect(statusOf('stream-1', 'ana')).toBeUndefined();
        expect(mockServer.emit).not.toHaveBeenCalled();
      });

      it('is seen by whoever goes on air', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');

        await expect(
          guestsOf.acceptGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        expect(statusOf('stream-1', 'ana')).toBe('INVITED');
      });
    });

    describe('inviting', () => {
      it('invites a Profile, tells them and the room, and answers the guests', async () => {
        profilesFound('ana');

        const result = await guestsOf.inviteGuest('stream-1', HOST, {
          profileId: 'ana',
        });

        expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: 'ana' } }),
        );
        // The count of places is read with the live locked.
        expect(mockPrismaService.$queryRaw).toHaveBeenCalled();
        expect(statusOf('stream-1', 'ana')).toBe('INVITED');
        expect(mockServer.to).toHaveBeenCalledWith('user:ana');
        const host = { id: HOST, username: `${HOST}_name`, avatar: null };
        expect(mockServer.emit).toHaveBeenCalledWith('live:guest_invite', {
          streamId: 'stream-1',
          streamTitle: 'Live!',
          host,
          recorded: true,
        });
        expect(mockServer.emit).toHaveBeenCalledWith('live:cohost_invite', {
          streamId: 'stream-1',
          streamTitle: 'Live!',
          host,
          recorded: true,
        });
        const guestList = [
          {
            profileId: 'ana',
            username: 'ana_name',
            avatar: null,
            status: 'INVITED',
          },
        ];
        // The room is told nobody new is on air: an invite is between the
        // host and the invitee.
        expect(mockServer.to).toHaveBeenCalledWith('live:stream-1');
        expect(emitted('live:guests_changed')).toEqual([
          ['live:guests_changed', { streamId: 'stream-1', guests: [] }],
        ]);
        // The host alone is told who is invited.
        expect(mockServer.to).toHaveBeenCalledWith(`user:${HOST}`);
        expect(emitted('live:guest_invites')).toEqual([
          ['live:guest_invites', { streamId: 'stream-1', guests: guestList }],
        ]);
        // An invite is not being on air.
        expect(emitted('live:cohost_joined')).toEqual([]);
        expect(result).toEqual({
          success: true,
          profileId: 'ana',
          guests: guestList,
        });
      });

      it('invites the first Profile of a person when the person is named', async () => {
        profilesFound('ana');

        await guestsOf.inviteGuest('stream-1', HOST, { userId: 'user-2' });

        expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { userId: 'user-2' },
            orderBy: { createdAt: 'asc' },
          }),
        );
        expect(statusOf('stream-1', 'ana')).toBe('INVITED');
      });

      it('takes up to three guests, and refuses a fourth without taking anyone off', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'ON_AIR');
        seedGuest('stream-1', 'cai', 'INVITED');
        // Those out of the live take no place.
        seedGuest('stream-1', 'old', 'LEFT');
        profilesFound('dan');

        await expect(
          guestsOf.inviteGuest('stream-1', HOST, { profileId: 'dan' }),
        ).rejects.toMatchObject({ errorCode: 'LIVE_GUESTS_FULL' });

        expect(statusOf('stream-1', 'dan')).toBeUndefined();
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
        expect(statusOf('stream-1', 'bea')).toBe('ON_AIR');
        expect(statusOf('stream-1', 'cai')).toBe('INVITED');
        expect(mockRecording.stopCoHost).not.toHaveBeenCalled();
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
        expect(mockServer.emit).not.toHaveBeenCalled();
      });

      it('invites a third guest while two are on air, who stay on air', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'ON_AIR');
        profilesFound('cai');

        await guestsOf.inviteGuest('stream-1', HOST, { profileId: 'cai' });

        expect(statusOf('stream-1', 'cai')).toBe('INVITED');
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
        expect(statusOf('stream-1', 'bea')).toBe('ON_AIR');
        expect(mockRecording.stopCoHost).not.toHaveBeenCalled();
      });

      it('refuses to invite again a Profile already invited or on air', async () => {
        for (const status of ['INVITED', 'ON_AIR'] as const) {
          guests = [];
          seedGuest('stream-1', 'ana', status);
          profilesFound('ana');
          await expect(
            guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' }),
          ).rejects.toMatchObject({ errorCode: 'LIVE_GUEST_ALREADY_INVITED' });
          expect(statusOf('stream-1', 'ana')).toBe(status);
        }
      });

      it('invites again a Profile who declined, left or was removed, on the same row', async () => {
        for (const status of ['DECLINED', 'LEFT', 'REMOVED'] as const) {
          guests = [];
          seedGuest('stream-1', 'ana', status, {
            joinedAt: new Date(1),
            endedAt: new Date(2),
            wasOnAir: true,
          });
          profilesFound('ana');

          await guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' });

          expect(guests).toHaveLength(1);
          expect(guests[0]).toMatchObject({
            status: 'INVITED',
            joinedAt: null,
            endedAt: null,
            // That they were on air stays known: they may report the live.
            wasOnAir: true,
          });
        }
      });

      it.each([
        ['a live that does not exist', null, HOST, 'ana', 'STREAM_NOT_FOUND'],
        [
          'by anyone but the host',
          onAirLive(),
          'attacker',
          'ana',
          'ONLY_HOST_CAN_INVITE',
        ],
        [
          'to a live that ended',
          onAirLive({ status: 'ENDED' }),
          HOST,
          'ana',
          'STREAM_NOT_ACTIVE',
        ],
        [
          'a Profile that does not exist',
          onAirLive(),
          HOST,
          null,
          'USER_NOT_FOUND',
        ],
        ['the host themself', onAirLive(), HOST, HOST, 'CANNOT_INVITE_SELF'],
      ])(
        'refuses an invite to %s',
        async (_label, stream, caller, invitee, code) => {
          mockPrismaService.liveStream.findUnique.mockResolvedValue(stream);
          profilesFound(invitee);

          await expect(
            guestsOf.inviteGuest('stream-1', caller, {
              profileId: invitee ?? 'ghost',
            }),
          ).rejects.toMatchObject({ errorCode: code });
          expect(guests).toEqual([]);
          expect(mockServer.emit).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['a guest invited blocked them', 'INVITED', ['bea', 'ana']],
        ['they blocked a guest invited', 'INVITED', ['ana', 'bea']],
        ['a guest on air blocked them', 'ON_AIR', ['bea', 'ana']],
        ['they blocked a guest on air', 'ON_AIR', ['ana', 'bea']],
      ] as const)(
        'finds no Profile to invite when %s',
        async (_label, status, block) => {
          seedGuest('stream-1', 'bea', status);
          blocks = [[block[0], block[1]]];
          profilesFound('ana');

          await expect(
            guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' }),
          ).rejects.toMatchObject({ errorCode: 'USER_NOT_FOUND' });
          expect(statusOf('stream-1', 'ana')).toBeUndefined();
        },
      );

      it('invites a Profile in a block only with a guest who has no place any more', async () => {
        seedGuest('stream-1', 'bea', 'LEFT');
        blocks = [['bea', 'ana']];
        profilesFound('ana');

        await guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' });

        expect(statusOf('stream-1', 'ana')).toBe('INVITED');
      });

      it('finds no Profile to invite across a block', async () => {
        profilesFound('ana');
        mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b-1' });

        await expect(
          guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' }),
        ).rejects.toMatchObject({ errorCode: 'USER_NOT_FOUND' });
        expect(guests).toEqual([]);
      });

      it('reads the live again once locked: one that ended meanwhile takes no invite', async () => {
        profilesFound('ana');
        mockPrismaService.liveStream.findUnique
          .mockResolvedValueOnce(onAirLive())
          .mockResolvedValueOnce(onAirLive({ status: 'ENDED' }));

        await expect(
          guestsOf.inviteGuest('stream-1', HOST, { profileId: 'ana' }),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_ACTIVE' });
      });
    });

    describe('accepting', () => {
      it('puts on air, unrecorded, a guest whose app did not tell them', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        profilesFound(null);

        await guestsOf.acceptGuestInvite('stream-1', 'ana');

        expect(guests[0]).toMatchObject({
          status: 'ON_AIR',
          toldRecorded: false,
        });
      });

      it('puts the invited Profile on air with a token that may publish, to be recorded as themself', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        profilesFound(null);

        const result = await guestsOf.acceptGuestInvite(
          'stream-1',
          'ana',
          true,
        );

        expect(typeof result.token).toBe('string');
        expect(result.streamId).toBe('stream-1');
        const grant = JSON.parse(
          Buffer.from(result.token.split('.')[1], 'base64url').toString(),
        );
        expect(grant.sub).toBe('ana');
        expect(grant.video).toMatchObject({
          room: 'stream-1',
          canPublish: true,
        });
        expect(guests[0]).toMatchObject({
          status: 'ON_AIR',
          joinedAt: expect.any(Date),
          toldRecorded: true,
          wasOnAir: true,
        });
        expect(mockServer.emit).toHaveBeenCalledWith('live:cohost_joined', {
          coHostId: 'ana',
          coHostUsername: 'ana_name',
        });
        expect(mockServer.emit).toHaveBeenCalledWith('live:guests_changed', {
          streamId: 'stream-1',
          guests: [
            {
              profileId: 'ana',
              username: 'ana_name',
              avatar: null,
              status: 'ON_AIR',
            },
          ],
        });
      });

      it.each([true, false])(
        'gives a guest already on air a token again, and changes only whether this app told them of the recording (%s)',
        async (told) => {
          seedGuest('stream-1', 'ana', 'ON_AIR', {
            joinedAt: new Date(5),
            toldRecorded: !told,
          });

          const result = await guestsOf.acceptGuestInvite(
            'stream-1',
            'ana',
            told,
          );

          expect(typeof result.token).toBe('string');
          expect(guests[0]).toMatchObject({
            status: 'ON_AIR',
            joinedAt: new Date(5),
            toldRecorded: told,
          });
          expect(mockServer.emit).not.toHaveBeenCalled();
        },
      );

      it('puts on air under the live lock', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');

        await guestsOf.acceptGuestInvite('stream-1', 'ana');

        expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.$queryRaw.mock.calls[0][1]).toBe('stream-1');
        const [lockOrder] =
          mockPrismaService.$queryRaw.mock.invocationCallOrder;
        expect(lockOrder).toBeLessThan(
          mockPrismaService.liveGuest.updateMany.mock.invocationCallOrder[0],
        );
      });

      it('refuses a guest removed between the read and the write, with no token and nothing on air', async () => {
        // The row says removed; the read made before it was changed says
        // invited.
        seedGuest('stream-1', 'ana', 'REMOVED');
        mockPrismaService.liveGuest.findMany.mockResolvedValueOnce([
          { profileId: 'ana', status: 'INVITED' },
        ]);
        const createToken = vi.spyOn(
          (service as any).liveKitTokenService,
          'createToken',
        );

        await expect(
          guestsOf.acceptGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });

        expect(statusOf('stream-1', 'ana')).toBe('REMOVED');
        expect(createToken).not.toHaveBeenCalled();
        expect(mockServer.emit).not.toHaveBeenCalled();
        createToken.mockRestore();
      });

      it('refuses a Profile not invited, or invited no more', async () => {
        for (const status of [null, 'DECLINED', 'LEFT', 'REMOVED'] as const) {
          guests = [];
          if (status) seedGuest('stream-1', 'ana', status);
          await expect(
            guestsOf.acceptGuestInvite('stream-1', 'ana'),
          ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        }
      });

      it.each([
        ['a guest on air blocked them', 'ON_AIR', ['bea', 'ana']],
        ['they blocked a guest on air', 'ON_AIR', ['ana', 'bea']],
        ['a guest invited blocked them', 'INVITED', ['bea', 'ana']],
        ['they blocked a guest invited', 'INVITED', ['ana', 'bea']],
      ] as const)(
        'refuses to put on air an invitee when %s, with no token',
        async (_label, status, block) => {
          seedGuest('stream-1', 'bea', status);
          seedGuest('stream-1', 'ana', 'INVITED');
          blocks = [[block[0], block[1]]];
          const createToken = vi.spyOn(
            (service as any).liveKitTokenService,
            'createToken',
          );

          await expect(
            guestsOf.acceptGuestInvite('stream-1', 'ana'),
          ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });

          expect(statusOf('stream-1', 'ana')).toBe('INVITED');
          expect(createToken).not.toHaveBeenCalled();
          createToken.mockRestore();
        },
      );

      it('refuses when three guests are already on air', async () => {
        for (const other of ['bea', 'cai', 'dan']) {
          seedGuest('stream-1', other, 'ON_AIR');
        }
        seedGuest('stream-1', 'ana', 'INVITED');

        await expect(
          guestsOf.acceptGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'LIVE_GUESTS_FULL' });
        expect(statusOf('stream-1', 'ana')).toBe('INVITED');
      });

      it('refuses a live that ended, one that does not exist, and a block with the host', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        mockPrismaService.liveStream.findUnique
          .mockResolvedValueOnce(onAirLive({ status: 'ENDED' }))
          .mockResolvedValueOnce(onAirLive({ status: 'ENDED' }));
        await expect(
          guestsOf.acceptGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_ACTIVE' });

        mockPrismaService.liveStream.findUnique.mockResolvedValueOnce(null);
        await expect(
          guestsOf.acceptGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });

        mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b-1' });
        await expect(
          guestsOf.acceptGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        expect(statusOf('stream-1', 'ana')).toBe('INVITED');
      });

      it('reads the live again once locked: one gone meanwhile is answered as it was', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        mockPrismaService.liveStream.findUnique
          .mockResolvedValueOnce(onAirLive())
          .mockResolvedValueOnce(null);

        await guestsOf.acceptGuestInvite('stream-1', 'ana');

        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
      });
    });

    describe('declining', () => {
      it('the invited Profile declines, and the room is told', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');

        await expect(
          guestsOf.declineGuestInvite('stream-1', 'ana'),
        ).resolves.toEqual({ success: true });

        expect(guests[0]).toMatchObject({
          status: 'DECLINED',
          endedAt: expect.any(Date),
        });
        expect(mockServer.emit).toHaveBeenCalledWith('live:guests_changed', {
          streamId: 'stream-1',
          guests: [],
        });
      });

      it('declined on one device, the invite goes from the others of that person', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');

        await guestsOf.declineGuestInvite('stream-1', 'ana');

        const told = mockServer.emit.mock.calls.findIndex(
          ([name]: unknown[]) => name === 'live:guest_invite_withdrawn',
        );
        expect(mockServer.emit.mock.calls[told]?.[1]).toEqual({
          streamId: 'stream-1',
        });
        expect(mockServer.to.mock.calls[told]).toEqual(['user:ana']);
      });

      it('refuses a Profile not invited, or already on air', async () => {
        for (const status of [null, 'ON_AIR'] as const) {
          guests = [];
          if (status) seedGuest('stream-1', 'ana', status);
          await expect(
            guestsOf.declineGuestInvite('stream-1', 'ana'),
          ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        }
      });

      it('refuses an invite answered or removed meanwhile', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        mockPrismaService.liveGuest.updateMany.mockResolvedValueOnce({
          count: 0,
        });

        await expect(
          guestsOf.declineGuestInvite('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        expect(mockServer.emit).not.toHaveBeenCalled();
      });
    });

    describe('leaving', () => {
      it('a guest on air leaves: only their recording stops and they leave the room', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'ON_AIR');
        profilesFound(null);

        await expect(guestsOf.leaveAsGuest('stream-1', 'ana')).resolves.toEqual(
          {
            success: true,
          },
        );

        expect(statusOf('stream-1', 'ana')).toBe('LEFT');
        expect(statusOf('stream-1', 'bea')).toBe('ON_AIR');
        expect(mockRecording.stopCoHost.mock.calls).toEqual([
          ['stream-1', 'ana'],
        ]);
        // Their publishing is revoked, not their connection: they go back
        // to watching with the same identity, which a removal could cut.
        expect(mockRecording.stopPublishing.mock.calls).toEqual([
          ['stream-1', 'ana'],
        ]);
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
        // Bea is still on air: installed apps show her as the co-host.
        expect(emitted('live:cohost_left')).toEqual([]);
        expect(mockServer.emit).toHaveBeenCalledWith('live:cohost_joined', {
          coHostId: 'bea',
          coHostUsername: 'bea_name',
        });
        expect(emitted('live:guest_removed')).toEqual([]);
        expect(mockServer.emit).toHaveBeenCalledWith('live:guests_changed', {
          streamId: 'stream-1',
          guests: [
            {
              profileId: 'bea',
              username: 'bea_name',
              avatar: null,
              status: 'ON_AIR',
            },
          ],
        });
      });

      it('refuses a guest not on air', async () => {
        for (const status of [null, 'INVITED', 'LEFT'] as const) {
          guests = [];
          if (status) seedGuest('stream-1', 'ana', status);
          await expect(
            guestsOf.leaveAsGuest('stream-1', 'ana'),
          ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        }
        expect(mockRecording.stopCoHost).not.toHaveBeenCalled();
      });

      it('refuses a guest taken off meanwhile', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        mockPrismaService.liveGuest.findUnique
          .mockImplementationOnce(liveGuestFindUnique)
          .mockResolvedValueOnce({ status: 'REMOVED' });

        await expect(
          guestsOf.leaveAsGuest('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        expect(mockRecording.stopCoHost).not.toHaveBeenCalled();
      });
    });

    describe('removing', () => {
      it('the host removes one guest on air by Profile; the others go on', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'ON_AIR');
        seedGuest('stream-1', 'cai', 'INVITED');

        await expect(
          guestsOf.removeGuest('stream-1', HOST, 'bea'),
        ).resolves.toEqual({ success: true });

        expect(statusOf('stream-1', 'bea')).toBe('REMOVED');
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
        expect(statusOf('stream-1', 'cai')).toBe('INVITED');
        expect(mockServer.to).toHaveBeenCalledWith('user:bea');
        expect(mockServer.emit).toHaveBeenCalledWith('live:guest_removed', {
          streamId: 'stream-1',
        });
        expect(mockServer.emit).toHaveBeenCalledWith('live:cohost_removed', {
          streamId: 'stream-1',
        });
        expect(mockRecording.stopCoHost.mock.calls).toEqual([
          ['stream-1', 'bea'],
        ]);
        // The live service stops their publishing as well, after the app
        // was told, so it does not take that for a lost connection; they
        // stay connected to go on watching.
        expect(mockRecording.stopPublishing.mock.calls).toEqual([
          ['stream-1', 'bea'],
        ]);
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
        const told = mockServer.emit.mock.calls.findIndex(
          ([name]: unknown[]) => name === 'live:guest_removed',
        );
        expect(mockServer.emit.mock.invocationCallOrder[told]).toBeLessThan(
          mockRecording.stopPublishing.mock.invocationCallOrder[0],
        );
        expect(emitted('live:cohost_left')).toEqual([]);
        expect(mockServer.emit).toHaveBeenCalledWith('live:cohost_joined', {
          coHostId: 'ana',
          coHostUsername: 'ana_name',
        });
        // Taken off under the live's lock.
        expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.$queryRaw.mock.calls[0][1]).toBe('stream-1');
      });

      it('tells installed apps the co-host left once nobody is on air any more', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'INVITED');

        await guestsOf.removeGuest('stream-1', HOST, 'ana');

        expect(emitted('live:cohost_left')).toEqual([
          ['live:cohost_left', { coHostId: 'ana' }],
        ]);
        expect(emitted('live:cohost_joined')).toEqual([]);
      });

      it('the host removes a guest only invited, with nothing to stop', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');

        await guestsOf.removeGuest('stream-1', HOST, 'ana');

        expect(statusOf('stream-1', 'ana')).toBe('REMOVED');
        expect(mockRecording.stopCoHost).not.toHaveBeenCalled();
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
        expect(emitted('live:cohost_left')).toEqual([]);
      });

      it('tells the one invited, on their devices, that the invite was taken back, and not a guest who was on air', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        seedGuest('stream-1', 'bea', 'ON_AIR');

        await guestsOf.removeGuest('stream-1', HOST, 'ana');

        const told = mockServer.emit.mock.calls.findIndex(
          ([name]: unknown[]) => name === 'live:guest_invite_withdrawn',
        );
        expect(mockServer.emit.mock.calls[told]?.[1]).toEqual({
          streamId: 'stream-1',
        });
        // Each emit follows the room it is sent to.
        expect(mockServer.to.mock.calls[told]).toEqual(['user:ana']);

        await guestsOf.removeGuest('stream-1', HOST, 'bea');
        expect(emitted('live:guest_invite_withdrawn')).toHaveLength(1);
      });

      it('refuses anyone but the host, a Profile with no place, and a live that does not exist', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'LEFT');

        await expect(
          guestsOf.removeGuest('stream-1', 'ana', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'ONLY_HOST_CAN_REMOVE' });
        for (const guest of ['bea', 'nobody']) {
          await expect(
            guestsOf.removeGuest('stream-1', HOST, guest),
          ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        }
        mockPrismaService.liveStream.findUnique.mockResolvedValueOnce(null);
        await expect(
          guestsOf.removeGuest('stream-1', HOST, 'ana'),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
      });

      it('refuses a guest who left meanwhile', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        mockPrismaService.liveGuest.updateMany.mockResolvedValueOnce({
          count: 0,
        });

        await expect(
          guestsOf.removeGuest('stream-1', HOST, 'ana'),
        ).rejects.toMatchObject({ errorCode: 'NOT_A_LIVE_GUEST' });
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
        expect(mockRecording.stopPublishing).not.toHaveBeenCalled();
      });

      it('removing the co-host, as installed apps still do, removes every guest with a place', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'INVITED');
        seedGuest('stream-1', 'cai', 'LEFT');

        await expect(
          guestsOf.removeAllGuests('stream-1', HOST),
        ).resolves.toEqual({ success: true });

        expect(statusOf('stream-1', 'ana')).toBe('REMOVED');
        expect(statusOf('stream-1', 'bea')).toBe('REMOVED');
        expect(statusOf('stream-1', 'cai')).toBe('LEFT');
        expect(mockRecording.stopPublishing.mock.calls).toEqual([
          ['stream-1', 'ana'],
        ]);
      });

      it('removing the co-host is only for the host of a live that exists', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');

        await expect(
          guestsOf.removeAllGuests('stream-1', 'ana'),
        ).rejects.toMatchObject({ errorCode: 'ONLY_HOST_CAN_REMOVE' });
        mockPrismaService.liveStream.findUnique.mockResolvedValueOnce(null);
        await expect(
          guestsOf.removeAllGuests('stream-1', HOST),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
      });
    });

    describe('when the live ends', () => {
      it('every guest with a place is out of it', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'INVITED');
        seedGuest('stream-1', 'cai', 'DECLINED');
        mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
          { id: 'stream-1' },
        ]);

        await service.endStream(HOST);

        expect(statusOf('stream-1', 'ana')).toBe('LEFT');
        expect(statusOf('stream-1', 'bea')).toBe('LEFT');
        expect(statusOf('stream-1', 'cai')).toBe('DECLINED');
      });

      it('a new live of the host ends the guests of the one it replaces', async () => {
        seedGuest('stream-old', 'ana', 'ON_AIR');
        seedGuest('stream-other', 'bea', 'ON_AIR');
        mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
          { id: 'stream-old' },
        ]);
        mockPrismaService.liveStream.create.mockResolvedValue({
          id: 'stream-new',
          hostId: HOST,
        });

        await service.startStream(HOST, 'x');

        expect(statusOf('stream-old', 'ana')).toBe('LEFT');
        expect(statusOf('stream-other', 'bea')).toBe('ON_AIR');
        // Its room too, and only its room.
        expect(mockRecording.closeRoom.mock.calls).toEqual([['stream-old']]);
      });
    });

    describe('a guest on air in a block with a viewer', () => {
      const shown = {
        id: HOST,
        username: 'host',
        avatar: null,
        isAccountBanned: false,
        suspendedUntil: null,
        user: { isActive: true, deactivatedAt: null },
      };
      beforeEach(() => {
        mockPrismaService.liveStream.findUnique.mockResolvedValue({
          id: 'stream-1',
          hostId: HOST,
          status: 'LIVE',
          audience: 'EVERYONE',
          host: shown,
          guests: [],
        });
      });
      const refused = async (viewer: string) => {
        await expect(
          service.getViewerToken('stream-1', viewer),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND', status: 404 });
        await expect(
          viewing.getStream('stream-1', viewer),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND', status: 404 });
      };
      const allowed = async (viewer: string) => {
        await expect(
          service.getViewerToken('stream-1', viewer),
        ).resolves.toHaveProperty('token');
        await expect(
          viewing.getStream('stream-1', viewer),
        ).resolves.toBeTruthy();
      };

      it('refuses the token and the page to a viewer the guest blocked, as a live not found', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        blocks = [['ana', 'zed']];
        await refused('zed');
      });

      it('refuses them to a viewer who blocked the guest', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        blocks = [['zed', 'ana']];
        await refused('zed');
      });

      it('hides nothing for a guest only invited, nor once the guest left the air', async () => {
        blocks = [['ana', 'zed']];
        seedGuest('stream-1', 'ana', 'INVITED');
        await allowed('zed');
        guests[0].status = 'LEFT';
        await allowed('zed');
      });

      it('leaves the host, the other guests and everyone else as they are', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'bea', 'ON_AIR');
        blocks = [
          ['ana', 'bea'],
          ['ana', 'zed'],
        ];
        await allowed('bea');
        await allowed('someone');
        await expect(viewing.getStream('stream-1', HOST)).resolves.toBeTruthy();
      });

      it('leaves out of the list for the viewer the lives with such a guest on air', async () => {
        blocks = [
          ['ana', 'zed'],
          ['zed', 'cai'],
        ];

        await viewing.getActiveStreams('zed');

        const [args] =
          mockPrismaService.liveStream.findMany.mock.calls.at(-1) ?? [];
        expect(args.where.AND).toEqual([
          {
            OR: [
              {
                OR: [
                  { audience: 'EVERYONE' },
                  {
                    audience: 'CLOSE_FRIENDS',
                    host: { closeFriends: { some: { friendId: 'zed' } } },
                  },
                ],
                NOT: {
                  guests: {
                    some: {
                      status: 'ON_AIR',
                      profileId: { in: ['ana', 'cai'] },
                    },
                  },
                },
              },
              { hostId: 'zed' },
              {
                guests: {
                  some: {
                    profileId: 'zed',
                    status: { in: ['INVITED', 'ON_AIR'] },
                  },
                },
              },
            ],
          },
        ]);
      });

      it('going on air tells exactly those in a block with the guest and takes them out of the room', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        seedGuest('stream-1', 'bea', 'ON_AIR');
        blocks = [
          ['ana', 'zed'],
          ['yan', 'ana'],
          // A block that is not the guest's is not theirs to hide.
          ['someone', 'else'],
        ];

        const result = await guestsOf.acceptGuestInvite('stream-1', 'ana');
        await settle();

        expect(typeof result.token).toBe('string');
        // Their connections leave the live's room for comments, which tells
        // those in it; nobody is told on their other devices.
        const told = mockServer.to.mock.calls.map(
          ([room]: unknown[]) => room as string,
        );
        for (const id of ['zed', 'yan', 'bea', 'someone', 'else']) {
          expect(told).not.toContain(`user:${id}`);
        }
        expect(mockGateway.leaveLiveRoom.mock.calls).toEqual([
          ['zed', 'stream-1'],
          ['yan', 'stream-1'],
        ]);
        // By the identity of their watching token: the Profile's id.
        expect(mockRecording.removeFromRoom.mock.calls).toEqual([
          ['stream-1', 'zed'],
          ['stream-1', 'yan'],
        ]);
      });

      it('does not hold going on air on taking them out', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        blocks = [['ana', 'zed']];
        mockRecording.removeFromRoom.mockReturnValueOnce(
          new Promise(() => undefined),
        );

        const result = await guestsOf.acceptGuestInvite('stream-1', 'ana');

        expect(typeof result.token).toBe('string');
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
      });

      it('takes those in a block out of the live room before telling the room who went on air', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        blocks = [['ana', 'zed']];

        await guestsOf.acceptGuestInvite('stream-1', 'ana');

        const [left] = mockGateway.leaveLiveRoom.mock.invocationCallOrder;
        const orderOf = (event: string) =>
          mockServer.emit.mock.invocationCallOrder[
            mockServer.emit.mock.calls.findIndex(
              ([name]: unknown[]) => name === event,
            )
          ];
        expect(left).toBeDefined();
        expect(left).toBeLessThan(orderOf('live:cohost_joined'));
        expect(left).toBeLessThan(orderOf('live:guests_changed'));
      });

      it('takes out the others when taking out one fails', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        blocks = [
          ['ana', 'zed'],
          ['ana', 'yan'],
        ];
        mockRecording.removeFromRoom.mockRejectedValueOnce(new Error('down'));

        await guestsOf.acceptGuestInvite('stream-1', 'ana');
        await settle();

        expect(mockRecording.removeFromRoom.mock.calls).toEqual([
          ['stream-1', 'zed'],
          ['stream-1', 'yan'],
        ]);
        expect(mockGateway.leaveLiveRoom).toHaveBeenCalledWith(
          'yan',
          'stream-1',
        );
      });

      it('takes out only the Profile in the block, never another Profile of the same person', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        // zed and zed-work are two Profiles of one person; only zed is in a
        // block with the guest.
        mockPrismaService.profile.findMany.mockImplementation(
          async ({ where }: { where: { id: { in: string[] } } }) =>
            where.id.in.map((id) => ({ id, userId: 'one-person' })),
        );
        blocks = [['ana', 'zed']];

        await guestsOf.acceptGuestInvite('stream-1', 'ana');
        await settle();

        expect(mockRecording.removeFromRoom.mock.calls).toEqual([
          ['stream-1', 'zed'],
        ]);
        expect(mockServer.to).not.toHaveBeenCalledWith('user:zed-work');
      });

      it('goes on air even when taking someone out of the room fails', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        blocks = [['ana', 'zed']];
        mockRecording.removeFromRoom.mockRejectedValueOnce(new Error('down'));

        const result = await guestsOf.acceptGuestInvite('stream-1', 'ana');

        expect(typeof result.token).toBe('string');
        expect(statusOf('stream-1', 'ana')).toBe('ON_AIR');
        expect(mockServer.emit).toHaveBeenCalledWith(
          'live:cohost_joined',
          expect.objectContaining({ coHostId: 'ana' }),
        );
      });

      it('goes on air even when the blocks cannot be read', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        mockPrismaService.block.findMany.mockRejectedValueOnce(
          new Error('db down'),
        );

        const result = await guestsOf.acceptGuestInvite('stream-1', 'ana');
        await settle();

        expect(typeof result.token).toBe('string');
        expect(mockGateway.leaveLiveRoom).not.toHaveBeenCalled();
      });

      it('tells nobody when the guest has no block', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');

        await guestsOf.acceptGuestInvite('stream-1', 'ana');
        await settle();

        expect(mockGateway.leaveLiveRoom).not.toHaveBeenCalled();
        expect(mockPrismaService.profile.findMany).not.toHaveBeenCalled();
      });
    });

    describe('a block made while a guest is on air', () => {
      // Rows of guests on air in lives on, as the query answers them.
      const onAirIn = (
        rows: {
          streamId: string;
          profileId: string;
          hostId: string;
          status?: GuestStatus;
        }[],
        others: string[] = [],
      ) =>
        mockPrismaService.liveGuest.findMany.mockResolvedValueOnce(
          rows.map(({ streamId, profileId, hostId, status = 'ON_AIR' }) => ({
            streamId,
            profileId,
            status,
            stream: {
              hostId,
              guests: [profileId, ...others].map((id) => ({ profileId: id })),
            },
          })),
        );

      // The lives each Profile hosts now, by the host.
      let hosted: Record<string, string[]> = {};

      beforeEach(() => {
        hosted = {};
        mockPrismaService.liveStream.findMany.mockImplementation(
          async ({ where }: { where: { hostId: string } }) =>
            (hosted[where.hostId] ?? []).map((id) => ({ id })),
        );
      });

      it('hides the live from the Profile the guest blocked', async () => {
        onAirIn([{ streamId: 'stream-1', profileId: 'ana', hostId: HOST }]);

        await blocking.hideOnBlock('ana', 'zed');

        const [args] = mockPrismaService.liveGuest.findMany.mock.calls[0];
        expect(args.where).toEqual({
          status: { in: ['INVITED', 'ON_AIR'] },
          profileId: { in: ['ana', 'zed'] },
          stream: { status: 'LIVE' },
        });
        expect(mockServer.to).not.toHaveBeenCalled();
        expect(mockGateway.leaveLiveRoom).toHaveBeenCalledWith(
          'zed',
          'stream-1',
        );
        expect(mockRecording.removeFromRoom.mock.calls).toEqual([
          ['stream-1', 'zed'],
        ]);
      });

      it('hides the live from the Profile who blocked the guest', async () => {
        onAirIn([{ streamId: 'stream-1', profileId: 'ana', hostId: HOST }]);

        await blocking.hideOnBlock('zed', 'ana');

        expect(mockGateway.leaveLiveRoom.mock.calls).toEqual([
          ['zed', 'stream-1'],
        ]);
        expect(mockRecording.removeFromRoom.mock.calls).toEqual([
          ['stream-1', 'zed'],
        ]);
      });

      it('never hides a live from its host, nor from one of its guests for another', async () => {
        onAirIn(
          [
            { streamId: 'stream-1', profileId: 'ana', hostId: 'zed' },
            { streamId: 'stream-2', profileId: 'ana', hostId: HOST },
          ],
          ['zed'],
        );

        await blocking.hideOnBlock('ana', 'zed');

        expect(mockGateway.leaveLiveRoom).not.toHaveBeenCalled();
        expect(mockServer.emit).not.toHaveBeenCalled();
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
      });

      it('tells a guest only invited, in a block with another, that the invite is withdrawn, and leaves both places as they are', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        seedGuest('stream-1', 'zed', 'INVITED');
        onAirIn(
          [
            { streamId: 'stream-1', profileId: 'ana', hostId: HOST },
            {
              streamId: 'stream-1',
              profileId: 'zed',
              hostId: HOST,
              status: 'INVITED',
            },
          ],
          ['ana', 'zed'],
        );

        await blocking.hideOnBlock('ana', 'zed');

        expect(mockServer.to.mock.calls).toEqual([['user:zed']]);
        expect(mockServer.emit.mock.calls).toEqual([
          ['live:guest_invite_withdrawn', { streamId: 'stream-1' }],
        ]);
        expect(statusOf('stream-1', 'zed')).toBe('INVITED');
        expect(mockGateway.leaveLiveRoom).not.toHaveBeenCalled();
      });

      it('leaves alone the invite of someone in a block with a mere viewer', async () => {
        onAirIn([
          {
            streamId: 'stream-1',
            profileId: 'ana',
            hostId: HOST,
            status: 'INVITED',
          },
        ]);

        await blocking.hideOnBlock('ana', 'zed');

        expect(mockServer.emit).not.toHaveBeenCalled();
        expect(mockGateway.leaveLiveRoom).not.toHaveBeenCalled();
      });

      it('tells someone invited who was not in the live’s room that it is unavailable, and nobody else out of it', async () => {
        mockGateway.leaveLiveRoom.mockResolvedValue(false);
        try {
          hosted = { [HOST]: ['stream-1'] };
          await blocking.hideOnBlock(HOST, 'zed');
          expect(mockServer.emit).not.toHaveBeenCalled();

          seedGuest('stream-1', 'ana', 'INVITED');
          await blocking.hideOnBlock(HOST, 'ana');
          expect(emitted('live:unavailable')).toEqual([
            ['live:unavailable', { streamId: 'stream-1' }],
          ]);
          expect(mockServer.to).toHaveBeenCalledWith('user:ana');
        } finally {
          mockGateway.leaveLiveRoom.mockResolvedValue(true);
        }
      });

      it.each([
        ['the host blocks the one invited', HOST, 'ana'],
        ['the one invited blocks the host', 'ana', HOST],
      ])('takes back the invite when %s, and tells them', async (_, by, of) => {
        seedGuest('stream-1', 'ana', 'INVITED');
        seedGuest('stream-1', 'bea', 'INVITED');
        seedGuest('stream-9', 'ana', 'INVITED');
        onAirIn([]);
        hosted = { [HOST]: ['stream-1'], another: ['stream-9'] };

        await blocking.hideOnBlock(by, of);

        // Not one to the live of someone else.
        expect(statusOf('stream-9', 'ana')).toBe('INVITED');
        expect(statusOf('stream-1', 'ana')).toBe('REMOVED');
        expect(statusOf('stream-1', 'bea')).toBe('INVITED');
        expect(emitted('live:guest_invite_withdrawn')).toEqual([
          ['live:guest_invite_withdrawn', { streamId: 'stream-1' }],
        ]);
        expect(mockServer.to).toHaveBeenCalledWith('user:ana');
        // The host's list of guests is without them.
        expect(emitted('live:guest_invites')[0][1].guests).toMatchObject([
          { profileId: 'bea' },
        ]);
      });

      it.each([
        ['its host blocks someone', HOST, 'zed'],
        ['someone blocks its host', 'zed', HOST],
      ])(
        'takes that person out of a live at once when %s, the video last',
        async (_, by, of) => {
          hosted = { [HOST]: ['stream-1'] };

          await blocking.hideOnBlock(by, of);

          expect(mockPrismaService.liveStream.findMany).toHaveBeenCalledWith({
            where: { hostId: HOST, status: 'LIVE' },
            select: { id: true },
          });
          // Leaving the room tells those in it; nothing else is said.
          expect(mockServer.emit).not.toHaveBeenCalled();
          expect(mockGateway.leaveLiveRoom.mock.calls).toEqual([
            ['zed', 'stream-1'],
          ]);
          expect(mockRecording.removeFromRoom.mock.calls).toEqual([
            ['stream-1', 'zed'],
          ]);
          expect(
            mockGateway.leaveLiveRoom.mock.invocationCallOrder[0],
          ).toBeLessThan(
            mockRecording.removeFromRoom.mock.invocationCallOrder[0],
          );
        },
      );

      it('takes a guest off air when the host blocks them, before they are out of the video, so they cannot come back as one', async () => {
        seedGuest('stream-1', 'ana', 'ON_AIR');
        onAirIn([{ streamId: 'stream-1', profileId: 'ana', hostId: HOST }]);
        hosted = { [HOST]: ['stream-1'] };
        let statusThen: string | undefined;
        mockRecording.removeFromRoom.mockImplementationOnce(async () => {
          statusThen = statusOf('stream-1', 'ana');
        });

        await blocking.hideOnBlock(HOST, 'ana');

        expect(statusThen).toBe('REMOVED');
        expect(mockRecording.stopCoHost).toHaveBeenCalledWith(
          'stream-1',
          'ana',
        );
        // Told once, on leaving the room.
        expect(mockGateway.leaveLiveRoom).toHaveBeenCalledTimes(1);
        expect(emitted('live:unavailable')).toEqual([]);
      });

      it('takes them out of the video even when their place as a guest cannot be read', async () => {
        hosted = { [HOST]: ['stream-1'] };
        mockPrismaService.$transaction.mockRejectedValueOnce(
          new Error('db down'),
        );

        await blocking.hideOnBlock(HOST, 'zed');

        expect(mockRecording.removeFromRoom.mock.calls).toEqual([
          ['stream-1', 'zed'],
        ]);
      });

      it('changes nothing for two who only watch', async () => {
        hosted = { [HOST]: ['stream-1'] };

        await blocking.hideOnBlock('ana', 'zed');

        expect(mockServer.emit).not.toHaveBeenCalled();
        expect(mockGateway.leaveLiveRoom).not.toHaveBeenCalled();
        expect(mockRecording.removeFromRoom).not.toHaveBeenCalled();
      });

      it('never fails the one who blocks when the lives of the host cannot be read, and hides the others all the same', async () => {
        onAirIn([{ streamId: 'stream-1', profileId: 'ana', hostId: HOST }]);
        mockPrismaService.liveStream.findMany.mockRejectedValueOnce(
          new Error('db down'),
        );

        await expect(
          blocking.hideOnBlock('ana', 'zed'),
        ).resolves.toBeUndefined();
        expect(mockGateway.leaveLiveRoom.mock.calls).toEqual([
          ['zed', 'stream-1'],
        ]);
      });

      it('never fails the one who blocks', async () => {
        mockPrismaService.liveGuest.findMany.mockRejectedValueOnce(
          new Error('db down'),
        );

        await expect(
          blocking.hideOnBlock('ana', 'zed'),
        ).resolves.toBeUndefined();
      });
    });

    describe('what a live answers', () => {
      const shownHost = {
        id: HOST,
        username: 'host',
        avatar: null,
        isAccountBanned: false,
        suspendedUntil: null,
        user: { isActive: true, deactivatedAt: null },
      };
      const row = (profileId: string, status: string) => ({
        profileId,
        status,
        profile: { username: `${profileId}_name`, avatar: null },
      });

      it('to a viewer, only the guests on air, and the first on air as the co-host installed apps show', async () => {
        mockPrismaService.liveStream.findUnique.mockResolvedValue({
          id: 'stream-1',
          hostId: HOST,
          coHostId: 'stale-column',
          status: 'LIVE',
          audience: 'EVERYONE',
          recordingStatus: 'RECORDING',
          host: shownHost,
          guests: [row('ana', 'ON_AIR'), row('bea', 'INVITED')],
        });

        const stream = await viewing.getStream('stream-1', 'viewer');

        const [args] = mockPrismaService.liveStream.findUnique.mock.calls[0];
        // Nothing of the recording, nor whether staff ended it: they are the
        // host's. Whether it is being recorded is read for who is invited.
        expect(Object.keys(args.select).sort()).toEqual([
          'audience',
          'endedAt',
          'guests',
          'host',
          'hostId',
          'id',
          'recordingStatus',
          'startedAt',
          'status',
          'title',
          'viewerCount',
        ]);
        expect(stream).not.toHaveProperty('recordingStatus');
        expect(args.select.guests).toEqual({
          where: { status: { in: ['INVITED', 'ON_AIR'] } },
          select: {
            profileId: true,
            status: true,
            // Read for the one invited, and answered to nobody else.
            invitedAt: true,
            profile: { select: { username: true, avatar: true } },
          },
          orderBy: [
            { joinedAt: { sort: 'asc', nulls: 'last' } },
            { invitedAt: 'asc' },
          ],
        });
        expect(stream.guests).toEqual([
          {
            profileId: 'ana',
            username: 'ana_name',
            avatar: null,
            status: 'ON_AIR',
          },
        ]);
        expect(stream.coHostId).toBe('ana');
        expect(stream.coHost).toEqual({
          id: 'ana',
          profile: { username: 'ana_name', avatar: null },
        });
      });

      it('to its host, the guests invited too', async () => {
        mockPrismaService.liveStream.findUnique.mockResolvedValue({
          id: 'stream-1',
          hostId: HOST,
          status: 'LIVE',
          audience: 'EVERYONE',
          host: shownHost,
          guests: [row('ana', 'ON_AIR'), row('bea', 'INVITED')],
        });

        const stream = await viewing.getStream('stream-1', HOST);

        expect(stream.guests).toEqual([
          {
            profileId: 'ana',
            username: 'ana_name',
            avatar: null,
            status: 'ON_AIR',
          },
          {
            profileId: 'bea',
            username: 'bea_name',
            avatar: null,
            status: 'INVITED',
          },
        ]);
      });

      it('to the one invited, their own invite while the live is on; to anyone else, that there is none', async () => {
        const invitedAt = new Date('2026-10-27T12:00:00Z');
        let recordingStatus = 'RECORDING';
        const live = (status = 'LIVE') => ({
          id: 'stream-1',
          hostId: HOST,
          status,
          audience: 'EVERYONE',
          recordingStatus,
          host: shownHost,
          guests: [
            { ...row('ana', 'ON_AIR'), invitedAt },
            { ...row('bea', 'INVITED'), invitedAt },
          ],
        });
        const answered = async (
          viewer: string | undefined,
          status?: string,
        ) => {
          mockPrismaService.liveStream.findUnique.mockResolvedValue(
            live(status),
          );
          seedGuest('stream-1', 'ana', 'ON_AIR');
          seedGuest('stream-1', 'bea', 'INVITED');
          return viewing.getStream('stream-1', viewer);
        };

        expect((await answered('bea')).invitation).toEqual({
          invitedAt,
          recorded: true,
        });
        // Not recorded: a live whose host is not, and where none is.
        for (recordingStatus of ['NONE', 'FAILED']) {
          expect((await answered('bea')).invitation?.recorded).toBe(false);
        }
        recordingStatus = 'RECORDING';
        mockRecording.isEnabled.mockReturnValueOnce(false);
        expect((await answered('bea')).invitation?.recorded).toBe(false);
        // On air already, the host, a viewer, and nobody in particular.
        for (const viewer of ['ana', HOST, 'viewer', undefined]) {
          expect((await answered(viewer)).invitation).toBeNull();
        }
        expect((await answered('bea', 'ENDED')).invitation).toBeNull();
        // Since in a block with the guest on air, whoever blocked whom: it
        // could not be accepted.
        for (const block of [
          ['ana', 'bea'],
          ['bea', 'ana'],
        ] as [string, string][]) {
          blocks = [block];
          expect((await answered('bea')).invitation).toBeNull();
        }
        blocks = [['bea', 'someone-else']];
        expect((await answered('bea')).invitation).toEqual({
          invitedAt,
          recorded: true,
        });
        // Nobody else learns of it, not even when it was sent.
        const toViewer = JSON.stringify(await answered('viewer'));
        expect(toViewer).not.toContain('bea');
        expect(toViewer).not.toContain('invitedAt');
        expect(toViewer).not.toContain('ecord');
      });

      it('in the list of lives, the invited only to the host, and never without a viewer', async () => {
        const lives = () => [
          {
            id: 'stream-1',
            hostId: HOST,
            host: { id: HOST, username: 'host', avatar: null },
            guests: [row('ana', 'ON_AIR'), row('bea', 'INVITED')],
          },
        ];
        const listed = async (viewer?: string) => {
          mockPrismaService.liveStream.findMany.mockResolvedValueOnce(lives());
          const [stream] = await viewing.getActiveStreams(viewer);
          return stream.guests.map((guest) => guest.profileId);
        };

        expect(await listed(HOST)).toEqual(['ana', 'bea']);
        expect(await listed('bea')).toEqual(['ana']);
        expect(await listed(undefined)).toEqual(['ana']);
      });

      it('no co-host while nobody is on air, whatever the old column says', async () => {
        mockPrismaService.liveStream.findMany.mockResolvedValueOnce([
          {
            id: 'stream-1',
            hostId: HOST,
            coHostId: 'stale-column',
            host: { id: HOST, username: 'host', avatar: null },
            guests: [row('bea', 'INVITED')],
          },
        ]);

        const [stream] = await viewing.getActiveStreams(HOST);

        expect(stream).toMatchObject({
          coHostId: null,
          coHost: null,
          guests: [{ profileId: 'bea', status: 'INVITED' }],
        });
      });

      it('lets a guest invited to a practice have a token to watch it', async () => {
        seedGuest('stream-1', 'ana', 'INVITED');
        mockPrismaService.liveStream.findUnique.mockResolvedValue({
          id: 'stream-1',
          hostId: HOST,
          status: 'LIVE',
          audience: 'PRACTICE',
          host: shownHost,
        });

        await expect(
          service.getViewerToken('stream-1', 'ana'),
        ).resolves.toHaveProperty('token');
        await expect(
          service.getViewerToken('stream-1', 'bea'),
        ).rejects.toMatchObject({ errorCode: 'STREAM_NOT_FOUND' });
      });
    });
  });
});
