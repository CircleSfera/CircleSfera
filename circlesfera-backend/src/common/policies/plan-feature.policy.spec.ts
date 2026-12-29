import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { hasPlanFeature } from './plan-feature.policy.js';

describe('hasPlanFeature', () => {
  const plans = (count: number) => {
    const read = vi.fn(async () => count);
    return {
      read,
      prisma: {
        platformSubscription: { count: read },
      } as unknown as PrismaService,
    };
  };

  it('counts a plan of this Profile that includes it and still gives it', async () => {
    const { prisma, read } = plans(1);

    await expect(hasPlanFeature(prisma, 'p-1', 'stories_plus')).resolves.toBe(
      true,
    );
    expect(read).toHaveBeenCalledWith({
      where: {
        profileId: 'p-1',
        status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
        plan: { features: { has: 'stories_plus' } },
      },
    });
  });

  it('is false without such a plan, and without a Profile reads nothing', async () => {
    const none = plans(0);
    await expect(
      hasPlanFeature(none.prisma, 'p-1', 'stories_plus'),
    ).resolves.toBe(false);

    const nobody = plans(1);
    await expect(
      hasPlanFeature(nobody.prisma, null, 'stories_plus'),
    ).resolves.toBe(false);
    expect(nobody.read).not.toHaveBeenCalled();
  });
});
