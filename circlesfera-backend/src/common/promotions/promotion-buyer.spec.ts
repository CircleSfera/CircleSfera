import { describe, expect, it, vi } from 'vitest';
import { promotionBuyerProfile } from './promotion-buyer.js';

type Profile = { id: string; accountType: string };

const told = (post: { profileId: string } | null, profiles: Profile[]) =>
  promotionBuyerProfile(
    {
      post: { findFirst: vi.fn().mockResolvedValue(post) },
      profile: {
        findFirst: vi.fn(
          async ({ where }) =>
            profiles.find(
              ({ accountType }) => accountType !== where.accountType?.not,
            ) ?? null,
        ),
      },
    } as never,
    { userId: 'buyer', targetId: 'post-1' },
  );

const PERSONAL = { id: 'personal', accountType: 'PERSONAL' };
const SHOP = { id: 'shop', accountType: 'BUSINESS' };

describe('promotionBuyerProfile', () => {
  it('is the Profile whose post is promoted', async () => {
    await expect(told({ profileId: 'other' }, [PERSONAL, SHOP])).resolves.toBe(
      'other',
    );
  });

  it('is one that can open its promotions once the post is gone', async () => {
    await expect(told(null, [PERSONAL, SHOP])).resolves.toBe('shop');
  });

  it('is the first when none can, and nobody without Profiles', async () => {
    await expect(told(null, [PERSONAL])).resolves.toBe('personal');
    await expect(told(null, [])).resolves.toBeNull();
  });
});
