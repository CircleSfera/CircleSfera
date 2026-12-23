import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { LiveService } from './live.service.js';
import {
  HOST_MISSING_MS,
  LiveHostPresenceService,
} from './live-host-presence.service.js';
import type { LiveRecordingService } from './recording/live-recording.service.js';

const LOOK_MS = 30_000;
const LOOKS_TO_END = HOST_MISSING_MS / LOOK_MS + 1;

describe('LiveHostPresenceService', () => {
  let lives: { id: string; hostId: string }[];
  // Who is in each open room; null when the live service does not say.
  let rooms: Map<string, string[] | null> | null;
  let endStream: ReturnType<typeof vi.fn>;
  let findMany: ReturnType<typeof vi.fn>;
  let isInRoom: ReturnType<typeof vi.fn>;
  let service: LiveHostPresenceService;
  let time: number;

  /** Looks as many times as said, half a minute apart; how many ended. */
  const look = async (times = 1) => {
    let ended = 0;
    for (let i = 0; i < times; i++) {
      ended += await service.endLivesWithoutHost(new Date(time));
      time += LOOK_MS;
    }
    return ended;
  };

  beforeEach(() => {
    time = new Date('2026-10-27T12:00:00Z').getTime();
    lives = [{ id: 's1', hostId: 'ana' }];
    rooms = new Map([['s1', ['ana', 'viewer']]]);
    endStream = vi.fn(async (_host: string, id: string) => {
      const before = lives.length;
      lives = lives.filter((live) => live.id !== id);
      return { success: true, endedCount: before - lives.length };
    });
    findMany = vi.fn(async () => lives);
    isInRoom = vi.fn(async (id: string, identity: string) => {
      const people = rooms?.get(id);
      return people ? people.includes(identity) : null;
    });
    const recording = {
      openRooms: vi.fn(async () => rooms && new Set(rooms.keys())),
      isInRoom,
    };
    service = new LiveHostPresenceService(
      { liveStream: { findMany } } as unknown as PrismaService,
      { endStream } as unknown as LiveService,
      recording as unknown as LiveRecordingService,
    );
  });

  it('leaves alone a live whose host is in its room', async () => {
    await expect(look(LOOKS_TO_END * 2)).resolves.toBe(0);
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

      await expect(look(LOOKS_TO_END - 1)).resolves.toBe(0);
      expect(endStream).not.toHaveBeenCalled();
      await expect(look()).resolves.toBe(1);
      expect(endStream).toHaveBeenCalledExactlyOnceWith('ana', 's1');
    },
  );

  it('counts again from the start for a host who came back in between', async () => {
    rooms?.set('s1', []);
    await look(LOOKS_TO_END - 1);
    rooms?.set('s1', ['ana']);
    await look();
    rooms?.set('s1', []);
    await expect(look(LOOKS_TO_END - 1)).resolves.toBe(0);
    await expect(look()).resolves.toBe(1);
  });

  it('goes on counting over one look without an answer', async () => {
    rooms = new Map([['s1', []]]);
    await look(2);
    rooms = null;
    await look();
    rooms = new Map([['s1', []]]);
    await expect(look(LOOKS_TO_END - 3)).resolves.toBe(1);
  });

  it('counts again after a while without knowing who was there', async () => {
    rooms = new Map([['s1', []]]);
    await look(2);
    rooms = null;
    await look(LOOKS_TO_END);
    rooms = new Map([['s1', null]]);
    await look(LOOKS_TO_END);
    expect(endStream).not.toHaveBeenCalled();

    // The host may have been there all that time.
    rooms = new Map([['s1', []]]);
    await expect(look(LOOKS_TO_END - 1)).resolves.toBe(0);
    await expect(look()).resolves.toBe(1);
  });

  it('goes on with the others when one cannot be ended, and never throws', async () => {
    lives = ['s1', 's2'].map((id) => ({ id, hostId: 'ana' }));
    rooms = new Map();
    await look(LOOKS_TO_END - 1);
    endStream.mockRejectedValueOnce(new Error('down'));
    await expect(look()).resolves.toBe(1);
    expect(endStream).toHaveBeenLastCalledWith('ana', 's2');
    // The one that could not is asked again.
    await expect(look()).resolves.toBe(1);

    findMany.mockRejectedValueOnce(new Error('down'));
    await expect(look()).resolves.toBe(0);
  });

  it('looks for every host, some at a time', async () => {
    lives = Array.from({ length: 23 }, (_, i) => ({
      id: `s${i}`,
      hostId: `h${i}`,
    }));
    rooms = new Map(lives.map(({ id }) => [id, []]));
    let asked = 0;
    let most = 0;
    isInRoom.mockImplementation(async () => {
      asked += 1;
      most = Math.max(most, asked);
      await Promise.resolve();
      asked -= 1;
      return false;
    });
    await expect(look(LOOKS_TO_END)).resolves.toBe(23);
    expect(most).toBe(10);
  });

  it('does not count a live its host ended at the same moment', async () => {
    rooms = new Map();
    await look(LOOKS_TO_END - 1);
    endStream.mockResolvedValueOnce({ success: true, endedCount: 0 });
    await expect(look()).resolves.toBe(0);
  });

  it('runs one round at a time', async () => {
    let answer: (rows: []) => void = () => {};
    findMany.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const first = service.endLivesWithoutHost();
    await service.endLivesWithoutHost();
    expect(findMany).toHaveBeenCalledOnce();
    answer([]);
    await first;
    await service.endLivesWithoutHost();
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
