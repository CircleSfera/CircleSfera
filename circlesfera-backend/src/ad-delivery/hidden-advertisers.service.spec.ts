import { HIDDEN_ADVERTISERS_MAX } from '@circlesfera/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HiddenAdvertisersService } from './hidden-advertisers.service.js';

describe('HiddenAdvertisersService', () => {
  const prisma = {
    profile: { findFirst: vi.fn() },
    hiddenAdvertiser: {
      findMany: vi.fn(),
      count: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  const NOT_BLOCKED = { blocking: { none: { blocked: { userId: 'me' } } } };
  const service = new HiddenAdvertisersService(prisma as never);

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.profile.findFirst.mockResolvedValue({ userId: 'its-owner' });
    prisma.hiddenAdvertiser.count.mockResolvedValue(0);
  });

  it('lists only those of the person, the last one first', async () => {
    const createdAt = new Date('2026-03-10T12:00:00.000Z');
    prisma.hiddenAdvertiser.findMany.mockResolvedValue([
      { createdAt, profile: { id: 'shop', username: 'acme', avatar: null } },
    ]);
    expect(await service.list('me')).toEqual([
      {
        profileId: 'shop',
        username: 'acme',
        avatar: null,
        hiddenAt: createdAt.toISOString(),
      },
    ]);
    expect(prisma.hiddenAdvertiser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'me', profile: NOT_BLOCKED },
        orderBy: { createdAt: 'desc' },
      }),
    );
  });

  it('hides one for the person, once however often it is asked', async () => {
    expect(await service.hide('me', 'shop')).toEqual({ success: true });
    expect(prisma.hiddenAdvertiser.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'me', profileId: 'shop' }],
      skipDuplicates: true,
    });
  });

  it('hides nobody who is not there or has blocked them, nor the person themselves', async () => {
    prisma.profile.findFirst.mockResolvedValueOnce(null);
    await expect(service.hide('me', 'gone')).rejects.toThrow('not found');
    expect(prisma.profile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'gone', ...NOT_BLOCKED } }),
    );
    prisma.profile.findFirst.mockResolvedValueOnce({ userId: 'me' });
    await expect(service.hide('me', 'mine')).rejects.toThrow('own ads');
    expect(prisma.hiddenAdvertiser.createMany).not.toHaveBeenCalled();
  });

  it('keeps no endless list, and does not count the one asked for', async () => {
    prisma.hiddenAdvertiser.count.mockResolvedValue(HIDDEN_ADVERTISERS_MAX);
    await expect(service.hide('me', 'shop')).rejects.toThrow('as many');
    expect(prisma.hiddenAdvertiser.createMany).not.toHaveBeenCalled();
    expect(prisma.hiddenAdvertiser.count).toHaveBeenCalledWith({
      where: { userId: 'me', profileId: { not: 'shop' } },
    });
  });

  it('shows one again for that person alone', async () => {
    expect(await service.show('me', 'shop')).toEqual({ success: true });
    expect(prisma.hiddenAdvertiser.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'me', profileId: 'shop' },
    });
  });
});
