import { HIDDEN_ADVERTISERS_MAX } from '@circlesfera/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HiddenAdvertisersService } from './hidden-advertisers.service.js';

describe('HiddenAdvertisersService', () => {
  const prisma = {
    profile: { findUnique: vi.fn() },
    hiddenAdvertiser: {
      findMany: vi.fn(),
      count: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  const service = new HiddenAdvertisersService(prisma as never);

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.profile.findUnique.mockResolvedValue({ userId: 'its-owner' });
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
        where: { userId: 'me' },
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

  it('hides nobody who is not there, nor the person themselves', async () => {
    prisma.profile.findUnique.mockResolvedValueOnce(null);
    await expect(service.hide('me', 'gone')).rejects.toThrow('not found');
    prisma.profile.findUnique.mockResolvedValueOnce({ userId: 'me' });
    await expect(service.hide('me', 'mine')).rejects.toThrow('own ads');
    expect(prisma.hiddenAdvertiser.createMany).not.toHaveBeenCalled();
  });

  it('keeps no endless list', async () => {
    prisma.hiddenAdvertiser.count.mockResolvedValue(HIDDEN_ADVERTISERS_MAX);
    await expect(service.hide('me', 'shop')).rejects.toThrow('as many');
    expect(prisma.hiddenAdvertiser.createMany).not.toHaveBeenCalled();
  });

  it('shows one again for that person alone', async () => {
    expect(await service.show('me', 'shop')).toEqual({ success: true });
    expect(prisma.hiddenAdvertiser.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'me', profileId: 'shop' },
    });
  });
});
