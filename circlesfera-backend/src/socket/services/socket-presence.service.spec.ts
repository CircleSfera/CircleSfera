import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { SocketPresenceService } from './socket-presence.service.js';

describe('SocketPresenceService', () => {
  let service: SocketPresenceService;
  let prisma: {
    follow: { findMany: ReturnType<typeof vi.fn> };
    user: {
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prisma = {
      follow: { findMany: vi.fn() },
      user: { update: vi.fn(), updateMany: vi.fn() },
    };
    service = new SocketPresenceService(prisma as unknown as PrismaService);
  });

  it('getFollowPresenceRooms returns presence rooms for followed profiles', async () => {
    prisma.follow.findMany.mockResolvedValue([
      { followingId: 'p-2' },
      { followingId: 'p-3' },
    ]);

    const rooms = await service.getFollowPresenceRooms('p-1');

    expect(prisma.follow.findMany).toHaveBeenCalledWith({
      where: {
        followerId: 'p-1',
        following: { restricting: { none: { restrictedId: 'p-1' } } },
      },
      select: { followingId: true },
    });
    expect(rooms).toEqual(['presence:p-2', 'presence:p-3']);
  });

  it('setUserOnline updates user online state', async () => {
    await service.setUserOnline('u-1');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { isOnline: true, lastSeenAt: expect.any(Date) },
    });
  });

  it('setStillHere writes when they were last here, and nothing else', async () => {
    await service.setStillHere(['u-1', 'u-2']);

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u-1', 'u-2'] } },
      data: { lastSeenAt: expect.any(Date) },
    });
  });

  it('setUserOffline updates user offline state and lastSeenAt timestamp', async () => {
    const { lastSeenAt } = await service.setUserOffline('u-1');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { isOnline: false, lastSeenAt: expect.any(Date) },
    });
    expect(lastSeenAt).toBeInstanceOf(Date);
  });

  it('getOnlineUsersCount returns total count of users currently online', async () => {
    (prisma.user as any).count = vi.fn().mockResolvedValue(42);

    const count = await service.getOnlineUsersCount();

    expect((prisma.user as any).count).toHaveBeenCalledWith({
      where: { isOnline: true },
    });
    expect(count).toBe(42);
  });
});
