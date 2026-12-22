import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { LiveRealtimeService } from './live-realtime.service.js';

describe('LiveRealtimeService', () => {
  let service: LiveRealtimeService;
  let prisma: {
    liveStream: {
      updateMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    user: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    profile: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prisma = {
      liveStream: {
        updateMany: vi.fn(),
        findUnique: vi.fn(),
      },
      user: {
        findUnique: vi.fn(),
      },
      profile: {
        findUnique: vi.fn(),
      },
    };
    service = new LiveRealtimeService(prisma as unknown as PrismaService);
  });

  describe('canEnterRoom', () => {
    it('lets in to the room of a live for everyone on air, and keeps out of an ended one', async () => {
      const live = {
        status: 'LIVE',
        id: 'stream-1',
        hostId: 'host',
        audience: 'EVERYONE',
        host: {
          isAccountBanned: false,
          suspendedUntil: null,
          user: { isActive: true, deactivatedAt: null },
        },
      };
      Object.assign(prisma, {
        block: { findFirst: vi.fn().mockResolvedValue(null) },
        liveGuest: { findMany: vi.fn().mockResolvedValue([]) },
      });
      Object.assign(prisma.user, { findMany: vi.fn().mockResolvedValue([]) });
      prisma.liveStream.findUnique.mockResolvedValueOnce(live);
      expect(await service.canEnterRoom('s-1', 'viewer')).toBe(true);

      prisma.liveStream.findUnique.mockResolvedValueOnce({
        ...live,
        status: 'ENDED',
      });
      expect(await service.canEnterRoom('s-1', 'viewer')).toBe(false);
    });
  });

  describe('setWatching', () => {
    it('keeps on the live how many are watching: each Profile once, and never the host', async () => {
      prisma.liveStream.findUnique.mockResolvedValue({ hostId: 'host' });
      prisma.liveStream.updateMany.mockResolvedValue({ count: 1 });

      const counted = await service.setWatching('stream-1', [
        'ana',
        'host',
        'bea',
        'ana',
        'host',
      ]);

      expect(counted).toEqual({ viewerCount: 2, changed: true });
      // Written only when it is another number.
      expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
        where: { id: 'stream-1', viewerCount: { not: 2 } },
        data: { viewerCount: 2 },
      });
    });

    it('says when the number is the one the live already had', async () => {
      prisma.liveStream.findUnique.mockResolvedValue({ hostId: 'host' });
      prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });

      expect(await service.setWatching('stream-1', ['ana'])).toEqual({
        viewerCount: 1,
        changed: false,
      });
    });

    it('answers nothing for a live that is gone', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(null);

      expect(await service.setWatching('stream-1', ['ana'])).toBeNull();
      expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    });

    it.each([[new Error('DB error')], ['raw string error']])(
      'answers nothing when the database fails (%s)',
      async (failure) => {
        prisma.liveStream.findUnique.mockResolvedValue({ hostId: 'host' });
        prisma.liveStream.updateMany.mockRejectedValue(failure);

        expect(await service.setWatching('stream-1', ['ana'])).toBeNull();
      },
    );
  });

  describe('isKeptOut', () => {
    it('asks once, for the live with no block between the viewer and those on air', async () => {
      const findFirst = vi.fn().mockResolvedValueOnce({ id: 's-1' });
      Object.assign(prisma.liveStream, { findFirst });

      expect(await service.isKeptOut('s-1', 'zed')).toBe(false);
      expect(findFirst).toHaveBeenCalledTimes(1);
      const [{ where }] = findFirst.mock.calls[0];
      const inBlock = {
        OR: [
          { blocking: { some: { blockedId: 'zed' } } },
          { blockedBy: { some: { blockerId: 'zed' } } },
        ],
      };
      expect(where).toMatchObject({ id: 's-1', host: { NOT: inBlock } });
      expect(where.OR).toContainEqual({
        guests: { none: { status: 'ON_AIR', profile: inBlock } },
      });

      findFirst.mockResolvedValueOnce(null);
      expect(await service.isKeptOut('s-1', 'zed')).toBe(true);
    });
  });

  describe('isHostOnAir', () => {
    it.each([
      ['its host, on air', { hostId: 'host', status: 'LIVE' }, true],
      ['its host, once it is over', { hostId: 'host', status: 'ENDED' }, false],
      ['anyone else', { hostId: 'other', status: 'LIVE' }, false],
      ['a live that is gone', null, false],
    ])('%s', async (_who, stream, answer) => {
      prisma.liveStream.findUnique.mockResolvedValue(stream);

      expect(await service.isHostOnAir('stream-1', 'host')).toBe(answer);
    });
  });

  describe('isStreamHostOrOnAirGuest', () => {
    it('returns true when profile is stream host', async () => {
      prisma.liveStream.findUnique.mockResolvedValue({
        hostId: 'profile-host',
        guests: [],
      });

      expect(
        await service.isStreamHostOrOnAirGuest('stream-1', 'profile-host'),
      ).toBe(true);
    });

    it('returns true for a guest on air, reading only their own row', async () => {
      prisma.liveStream.findUnique.mockResolvedValue({
        hostId: 'profile-host',
        guests: [{ status: 'ON_AIR' }],
      });

      expect(
        await service.isStreamHostOrOnAirGuest('stream-1', 'profile-guest'),
      ).toBe(true);
      expect(prisma.liveStream.findUnique).toHaveBeenCalledWith({
        where: { id: 'stream-1' },
        select: {
          hostId: true,
          guests: {
            where: { profileId: 'profile-guest' },
            select: { status: true },
          },
        },
      });
    });

    it('returns false for a guest only invited, or out of the live', async () => {
      for (const status of ['INVITED', 'LEFT', 'REMOVED', 'DECLINED']) {
        prisma.liveStream.findUnique.mockResolvedValue({
          hostId: 'profile-host',
          guests: [{ status }],
        });
        expect(
          await service.isStreamHostOrOnAirGuest('stream-1', 'profile-guest'),
        ).toBe(false);
      }
    });

    it('returns false when profile is neither host nor guest', async () => {
      prisma.liveStream.findUnique.mockResolvedValue({
        hostId: 'profile-host',
        guests: [],
      });

      expect(
        await service.isStreamHostOrOnAirGuest('stream-1', 'viewer-profile'),
      ).toBe(false);
    });

    it('returns false if stream is not found', async () => {
      prisma.liveStream.findUnique.mockResolvedValue(null);

      expect(
        await service.isStreamHostOrOnAirGuest(
          'stream-nonexistent',
          'viewer-profile',
        ),
      ).toBe(false);
    });

    it('returns false when streamId or profileId is empty', async () => {
      expect(await service.isStreamHostOrOnAirGuest('', 'prof-1')).toBe(false);
      expect(await service.isStreamHostOrOnAirGuest('stream-1', '')).toBe(
        false,
      );
    });
  });

  describe('getChatAuthor', () => {
    it('shows a comment as the Profile the person is using', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        id: 'p-2',
        username: 'second',
        avatar: 'avatar.png',
      });

      const author = await service.getChatAuthor('p-2');

      expect(prisma.profile.findUnique).toHaveBeenCalledWith({
        where: { id: 'p-2' },
        select: { id: true, username: true, avatar: true },
      });
      expect(author).toEqual({
        id: 'p-2',
        username: 'second',
        avatar: 'avatar.png',
      });
    });

    it('is null for a Profile that no longer exists', async () => {
      prisma.profile.findUnique.mockResolvedValue(null);

      expect(await service.getChatAuthor('p-gone')).toBeNull();
    });
  });
});
