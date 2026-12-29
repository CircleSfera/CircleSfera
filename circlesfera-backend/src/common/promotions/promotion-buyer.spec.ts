import { describe, expect, it, vi } from 'vitest';
import { promotionBuyerProfile } from './promotion-buyer.js';

const NOW = new Date('2026-06-15T12:00:00Z');

type Profile = {
  id: string;
  accountType: string;
  isAccountBanned: boolean;
  suspendedUntil: Date | null;
};

const meets = (
  profile: Profile,
  where: {
    accountType?: { not: string };
    isAccountBanned?: boolean;
    OR?: [unknown, { suspendedUntil: { lte: Date } }];
  },
) =>
  profile.accountType !== where.accountType?.not &&
  (where.isAccountBanned === undefined ||
    profile.isAccountBanned === where.isAccountBanned) &&
  (!where.OR ||
    !profile.suspendedUntil ||
    profile.suspendedUntil <= where.OR[1].suspendedUntil.lte);

// The Profiles of the person, oldest first, and the one whose post, or story,
// it is.
const told = (
  author: Profile | null,
  profiles: Profile[],
  promoted: 'post' | 'story' = 'post',
) => {
  const written = (what: 'post' | 'story') => ({
    findFirst: vi.fn(async ({ where }) =>
      what === promoted &&
      where.id === 'target-1' &&
      author &&
      meets(author, where.profile)
        ? { profileId: author.id }
        : null,
    ),
  });
  return promotionBuyerProfile(
    {
      post: written('post'),
      story: written('story'),
      profile: {
        findFirst: vi.fn(
          async ({ where }) => profiles.find((p) => meets(p, where)) ?? null,
        ),
      },
    } as never,
    { userId: 'buyer', targetId: 'target-1' },
    NOW,
  );
};

const PERSONAL = {
  id: 'personal',
  accountType: 'PERSONAL',
  isAccountBanned: false,
  suspendedUntil: null,
};
const SHOP = { ...PERSONAL, id: 'shop', accountType: 'BUSINESS' };
const BANNED = { ...SHOP, id: 'banned', isAccountBanned: true };
const SUSPENDED = {
  ...SHOP,
  id: 'suspended',
  suspendedUntil: new Date('2026-07-01T00:00:00Z'),
};

describe('promotionBuyerProfile', () => {
  it('is the Profile whose post is promoted', async () => {
    await expect(told(PERSONAL, [SHOP, PERSONAL])).resolves.toBe('personal');
  });

  it('is the Profile whose story is promoted, unless nobody can open it', async () => {
    await expect(told(PERSONAL, [SHOP, PERSONAL], 'story')).resolves.toBe(
      'personal',
    );
    await expect(told(BANNED, [BANNED, SHOP], 'story')).resolves.toBe('shop');
  });

  it.each([BANNED, SUSPENDED])(
    'is another when nobody can open the one of the post: $id',
    async (author) => {
      await expect(told(author, [author, PERSONAL, SHOP])).resolves.toBe(
        'shop',
      );
      await expect(told(author, [author])).resolves.toBe(author.id);
    },
  );

  it('is the one of the post again once its suspension ended', async () => {
    const back = { ...SUSPENDED, suspendedUntil: NOW };
    await expect(told(back, [SHOP, back])).resolves.toBe('suspended');
  });

  it('is one that can open its promotions once the post is gone', async () => {
    await expect(told(null, [PERSONAL, SHOP])).resolves.toBe('shop');
  });

  it('is the first when none can, and nobody without Profiles', async () => {
    await expect(told(null, [PERSONAL])).resolves.toBe('personal');
    await expect(told(null, [])).resolves.toBeNull();
  });
});
