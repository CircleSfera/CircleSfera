import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { LiveService } from './live.service.js';
import {
  HOST_MISSING_MS,
  LiveHostPresenceService,
} from './live-host-presence.service.js';
import type { LiveRecordingService } from './recording/live-recording.service.js';

const NOW = new Date('2026-10-27T12:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);

describe('LiveHostPresenceService', () => {
  // The lives on air, as the table holds them.
  let lives: { id: string; hostId: string; hostMissingSince: Date | null }[];
  // Who is in each open room; null when the live service does not say.
  let rooms: Map<string, string[] | null> | null;
  let endStream: ReturnType<typeof vi.fn>;
  let findMany: ReturnType<typeof vi.fn>;
  let service: LiveHostPresenceService;

  beforeEach(() => {
    lives = [{ id: 's1', hostId: 'ana', hostMissingSince: null }];
    rooms = new Map([['s1', ['ana', 'viewer']]]);
    endStream = vi.fn(async (_host: string, id: string) => {
      const before = lives.length;
      lives = lives.filter((live) => live.id !== id);
      return { success: true, endedCount: before - lives.length };
    });
    findMany = vi.fn(async () => lives.map((live) => ({ ...live })));
    const prisma = {
      liveStream: {
        findMany,
        updateMany: vi.fn(
          async (args: {
            where: { id: string };
            data: { hostMissingSince: Date | null };
          }) => {
            const live = lives.find(({ id }) => id === args.where.id);
            if (live) Object.assign(live, args.data);
            return { count: live ? 1 : 0 };
          },
        ),
      },
    };
    const recording = {
      openRooms: vi.fn(async () => rooms && new Set(rooms.keys())),
      isInRoom: vi.fn(async (id: string, identity: string) => {
        const people = rooms?.get(id);
        return people ? people.includes(identity) : null;
      }),
    };
    service = new LiveHostPresenceService(
      prisma as unknown as PrismaService,
      { endStream } as unknown as LiveService,
      recording as unknown as LiveRecordingService,
    );
  });

  it('leaves alone a live whose host is in its room', async () => {
    await service.endLivesWithoutHost(NOW);
    await service.endLivesWithoutHost(later(HOST_MISSING_MS));

    expect(lives[0].hostMissingSince).toBeNull();
    expect(endStream).not.toHaveBeenCalled();
  });

  it.each([
    ['only viewers are left in the room', ['viewer']],
    ['the room is gone', undefined],
  ])(
    'ends the live once its host has been gone long enough: %s',
    async (_case, people) => {
      if (people) rooms?.set('s1', people);
      else rooms?.delete('s1');

      await expect(service.endLivesWithoutHost(NOW)).resolves.toBe(0);
      await expect(
        service.endLivesWithoutHost(later(HOST_MISSING_MS - 1)),
      ).resolves.toBe(0);
      expect(endStream).not.toHaveBeenCalled();

      await expect(
        service.endLivesWithoutHost(later(HOST_MISSING_MS)),
      ).resolves.toBe(1);
      expect(endStream).toHaveBeenCalledExactlyOnceWith('ana', 's1');
    },
  );

  it('counts again from the start for a host who came back in between', async () => {
    rooms?.set('s1', []);
    await service.endLivesWithoutHost(NOW);
    rooms?.set('s1', ['ana']);
    await service.endLivesWithoutHost(later(60_000));
    expect(lives[0].hostMissingSince).toBeNull();

    rooms?.set('s1', []);
    await service.endLivesWithoutHost(later(HOST_MISSING_MS));
    await service.endLivesWithoutHost(later(HOST_MISSING_MS + 60_000));
    expect(endStream).not.toHaveBeenCalled();
  });

  it('ends nothing while the live service does not say who is there', async () => {
    lives[0].hostMissingSince = NOW;
    rooms = null;
    await service.endLivesWithoutHost(later(HOST_MISSING_MS * 5));
    rooms = new Map([['s1', null]]);
    await service.endLivesWithoutHost(later(HOST_MISSING_MS * 5));

    expect(endStream).not.toHaveBeenCalled();
    expect(lives[0].hostMissingSince).toEqual(NOW);
  });

  it('goes on with the others when one cannot be ended, and never throws', async () => {
    lives = ['s1', 's2'].map((id) => ({
      id,
      hostId: 'ana',
      hostMissingSince: NOW,
    }));
    rooms = new Map();
    endStream.mockRejectedValueOnce(new Error('down'));
    await expect(
      service.endLivesWithoutHost(later(HOST_MISSING_MS)),
    ).resolves.toBe(1);
    expect(endStream).toHaveBeenLastCalledWith('ana', 's2');

    findMany.mockRejectedValueOnce(new Error('down'));
    await expect(service.endLivesWithoutHost(NOW)).resolves.toBe(0);
  });

  it('does not count a live its host ended at the same moment', async () => {
    lives[0].hostMissingSince = NOW;
    rooms = new Map();
    endStream.mockResolvedValueOnce({ success: true, endedCount: 0 });

    await expect(
      service.endLivesWithoutHost(later(HOST_MISSING_MS)),
    ).resolves.toBe(0);
  });

  it('runs one round at a time', async () => {
    let answer: (rows: []) => void = () => {};
    findMany.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const first = service.endLivesWithoutHost(NOW);
    await service.endLivesWithoutHost(NOW);
    expect(findMany).toHaveBeenCalledOnce();
    answer([]);
    await first;
    await service.endLivesWithoutHost(NOW);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
