import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { JOIN_TOKEN_TTL_SECONDS } from '../live-kit-token.service.js';
import type { LiveRoomsService } from '../live-rooms.service.js';
import type { LiveRecordingService } from '../recording/live-recording.service.js';
import {
  LiveCapacityService,
  ROOM_GRACE_MS,
  ROOMS_CACHE_MS,
} from './live-capacity.service.js';

interface LiveRow {
  id: string;
  status: 'LIVE' | 'ENDED';
  startedAt: Date;
}

type Where = {
  status?: string;
  startedAt?: { gte: Date };
  OR?: ({ id: { in: string[] } } | { startedAt: { gte: Date } })[];
};

const fits = (row: LiveRow, where: Where) =>
  (where.status === undefined || row.status === where.status) &&
  (where.startedAt === undefined || row.startedAt >= where.startedAt.gte) &&
  (where.OR === undefined ||
    where.OR.some((side) =>
      'id' in side
        ? side.id.in.includes(row.id)
        : row.startedAt >= side.startedAt.gte,
    ));

describe('LiveCapacityService', () => {
  let lives: LiveRow[];
  let rooms: Set<string> | null;
  const recorder = {
    isEnabled: vi.fn(() => true),
    openRooms: vi.fn(async () => rooms),
    recordingsRunning: vi.fn(async () => 0),
    peopleSent: vi.fn(async () => 12),
    tracksRecorded: vi.fn(async () => 4),
  };
  let capacity: LiveCapacityService;

  const onAir = (id: string, minutesAgo: number) =>
    lives.push({
      id,
      status: 'LIVE',
      startedAt: new Date(Date.now() - minutesAgo * 60_000),
    });
  // Lives on air, each in its open room.
  const fill = (n: number) => {
    for (let i = 0; i < n; i++) {
      onAir(`l${i}`, 10);
      rooms?.add(`l${i}`);
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    lives = [];
    rooms = new Set();
    capacity = new LiveCapacityService(
      {
        liveStream: {
          count: vi.fn(
            async ({ where }: { where: Where }) =>
              lives.filter((row) => fits(row, where)).length,
          ),
        },
      } as unknown as PrismaService,
      recorder as unknown as LiveRecordingService,
      recorder as unknown as LiveRoomsService,
    );
  });

  it('counts lives and recordings, and the lives left without a room', async () => {
    fill(4);
    // Marked on air an hour ago; the live service has no room for it.
    onAir('stale', 60);
    recorder.recordingsRunning.mockResolvedValueOnce(3);

    await expect(capacity.report()).resolves.toMatchObject({
      lives: { onAir: 4, withoutRoom: 1, roomsRead: true },
      recordings: { running: 3, enabled: true },
    });
  });

  it('says what fills the live service and the recorder', async () => {
    await expect(capacity.load()).resolves.toEqual({
      peopleSent: 12,
      tracksRecorded: 4,
    });
  });

  it('counts one started while its host may still join with their token, room not open yet', async () => {
    expect(ROOM_GRACE_MS).toBeGreaterThanOrEqual(JOIN_TOKEN_TTL_SECONDS * 1000);
    onAir('reaching', 4.5);

    await expect(capacity.report()).resolves.toMatchObject({
      lives: { onAir: 1, withoutRoom: 0 },
    });
  });

  it('says when the rooms could not be read, and then says no live has no room', async () => {
    fill(2);
    // Left out by the 6-hour window: whether it has a room is not known.
    onAir('old', 7 * 60);
    rooms = null;

    await expect(capacity.report()).resolves.toMatchObject({
      lives: { onAir: 2, withoutRoom: 0, roomsRead: false },
    });
  });

  it('shares one reading of the rooms for a few seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await Promise.all([capacity.report(), capacity.report()]);
      expect(recorder.openRooms).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + ROOMS_CACHE_MS);
      await capacity.report();
      expect(recorder.openRooms).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
