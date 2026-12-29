import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdDeliveryService } from '../src/ad-delivery/ad-delivery.service.js';
import { AdRetentionService } from '../src/ad-delivery/ad-retention.service.js';
import { HiddenAdvertisersService } from '../src/ad-delivery/hidden-advertisers.service.js';
import { RecordPromotionInteractionUseCase } from '../src/creator/use-cases/promotions/commands/record-promotion-interaction.use-case.js';
import { ExperimentsService } from '../src/experiments/experiments.service.js';
import { FeedService } from '../src/feed/feed.service.js';
import { FeedPreferencesService } from '../src/feed/feed-preferences.service.js';
import { PaidPostsService } from '../src/feed/paid-posts.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createBlock, createPost, createProfile } from './factories/index.js';
import { createUser, generateTestSuffix } from './factories/user.factory.js';

// A promotion that was paid for reaches the feed, asked of a real database:
// the query names the relations of a post, and a wrong name makes the whole
// feed fail for everyone the promotion is for.
const prisma = new PrismaService(process.env.DATABASE_URL as string);
const feed = new FeedService(
  prisma,
  { get: async () => undefined, set: async () => undefined } as never,
  {} as never,
  { getInbox: async () => null } as never,
  new FeedPreferencesService(prisma),
  {} as never,
  new PaidPostsService(
    prisma,
    new FeedPreferencesService(prisma),
    new AdDeliveryService(prisma, {} as never),
    new AdRetentionService(
      prisma,
      new ExperimentsService(prisma, {
        get: async () => undefined,
        set: async () => undefined,
      } as never),
    ),
  ),
  {} as never,
);

describe('Promoted posts in the feed (e2e)', () => {
  // A country no one else has, so that only this viewer is reached.
  const country = `zz-${generateTestSuffix()}`;
  const userIds: string[] = [];
  // What this file puts on sale, and what of it this person is shown.
  const onSale = new Set<string>();
  const shown: string[] = [];
  let viewer: { userId: string; profileId: string };
  let viewerId: string;
  let viewerUserId: string;
  let advertiser: typeof viewer;

  async function person() {
    const user = await createUser(prisma, {
      dateOfBirth: new Date('1990-03-10T00:00:00Z'),
    });
    userIds.push(user.id);
    const profile = await createProfile(prisma, user.id);
    return { userId: user.id, profileId: profile.id };
  }

  async function promote(
    by: typeof advertiser,
    post: { contentRating?: 'MATURE'; caption?: string; checked?: false } = {},
  ) {
    const { checked = true, ...about } = post;
    const { id: postId } = await createPost(prisma, by.profileId, about);
    if (checked) {
      await prisma.post.update({
        where: { id: postId },
        data: { moderationPassedAt: new Date() },
      });
    }
    const promotion = await prisma.promotion.create({
      data: {
        userId: by.userId,
        targetType: 'POST',
        targetId: postId,
        budgetCents: 1000,
        dailyBudgetCents: 500,
        status: 'ACTIVE',
        chargedAt: new Date(),
        countries: country,
        endDate: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    onSale.add(promotion.id);
    return { postId, promotionId: promotion.id };
  }

  const promotedIn = async () => {
    const page = await feed.getFollowingFeed(viewerId, { page: 1, limit: 100 });
    return (page.data as { isPromoted?: boolean; promotionId?: string }[])
      .filter((post) => post.isPromoted)
      .map((post) => post.promotionId as string)
      .filter((id) => onSale.has(id))
      .sort();
  };

  beforeAll(async () => {
    viewer = await person();
    viewerId = viewer.profileId;
    viewerUserId = viewer.userId;
    await prisma.userSettings.update({
      where: { userId: viewer.userId },
      data: { country },
    });
    // Its own posts fill the page: one promoted post for every five, so there
    // is room for each one put on sale here, and none is left out by chance.
    for (let at = 0; at < 75; at += 1) await createPost(prisma, viewerId);
    advertiser = await person();
  }, 60_000);

  afterAll(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('shows the promoted post to someone it is aimed at', async () => {
    shown.push((await promote(advertiser)).promotionId);
    expect(await promotedIn()).toEqual(shown);
  });

  it('leaves out each one this person is not to be shown', async () => {
    // Each kept from this person for a reason of its own.
    await promote(advertiser, { contentRating: 'MATURE' });
    await promote(advertiser, { checked: false });
    await promote(advertiser, { caption: 'All about zeppelins' });
    await prisma.feedMutedKeyword.create({
      data: { profileId: viewerId, keyword: 'zeppelins' },
    });
    const nowPrivate = await person();
    await promote(nowPrivate);
    await prisma.profile.update({
      where: { id: nowPrivate.profileId },
      data: { privacyLevel: 'PRIVATE' },
    });
    const blocker = await person();
    await promote(blocker);
    await createBlock(prisma, blocker.profileId, viewerId);
    const hidden = await person();
    await promote(hidden);
    await prisma.feedHiddenAuthor.create({
      data: { profileId: viewerId, authorId: hidden.profileId },
    });
    const blocked = await person();
    await promote(blocked);
    await createBlock(prisma, viewerId, blocked.profileId);
    const muted = await person();
    await promote(muted);
    await prisma.mute.create({
      data: { muterId: viewerId, mutedId: muted.profileId },
    });
    const { postId } = await promote(advertiser);
    await prisma.post.update({
      where: { id: postId },
      data: { deletedAt: new Date() },
    });
    // In another language than the one they use the app in.
    const inEnglish = await promote(advertiser);
    await prisma.promotion.update({
      where: { id: inEnglish.promotionId },
      data: { languages: ['en'] },
    });
    // Nobody paid for it.
    const unpaid = await promote(advertiser);
    await prisma.promotion.update({
      where: { id: unpaid.promotionId },
      data: { chargedAt: null },
    });
    // The bank disputes its payment.
    const { promotionId } = await promote(advertiser);
    await prisma.promotion.update({
      where: { id: promotionId },
      data: { disputedAt: new Date() },
    });

    expect(await promotedIn()).toEqual(shown);
  });

  it('shows and charges nothing of an advertiser the person hid, until they show it again', async () => {
    const hidden = new HiddenAdvertisersService(prisma);
    const views = new RecordPromotionInteractionUseCase(prisma);
    const other = await person();
    const { promotionId } = await promote(other);
    const both = [...shown, promotionId].sort();
    expect(await promotedIn()).toEqual(both);

    await hidden.hide(viewerUserId, other.profileId);
    expect(await promotedIn()).toEqual(shown);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: false,
    });

    await hidden.show(viewerUserId, other.profileId);
    expect(await promotedIn()).toEqual(both);
    // Given to them, and moved to another language before they saw it.
    const speaks = (languages: ('es' | 'en')[]) =>
      prisma.promotion.update({
        where: { id: promotionId },
        data: { languages },
      });
    await speaks(['en']);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: false,
    });
    await speaks(['es']);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: true,
    });
    await prisma.promotion.delete({ where: { id: promotionId } });

    // One that blocked them since is not even named in their list.
    await hidden.hide(viewerUserId, other.profileId);
    expect(await hidden.list(viewerUserId)).toHaveLength(1);
    await createBlock(prisma, other.profileId, viewerId);
    expect(await hidden.list(viewerUserId)).toEqual([]);
  });

  it('counts the view of the person it was shown to, and of no one else', async () => {
    const { postId, promotionId } = await promote(advertiser);
    const views = new RecordPromotionInteractionUseCase(prisma);
    const stranger = await person();

    // Not shown yet: neither is counted.
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: false,
    });
    expect(await promotedIn()).toEqual([...shown, promotionId].sort());
    // Its post deleted, or its author's account closed, while this person
    // still has it on screen: not counted, so not charged either.
    const refused = async () => {
      expect(await views.recordView(promotionId, viewer)).toEqual({
        success: false,
      });
      const { reach } = await prisma.promotion.findUniqueOrThrow({
        where: { id: promotionId },
        select: { reach: true },
      });
      expect(reach).toBe(0);
    };
    const deleted = (deletedAt: Date | null) =>
      prisma.post.update({ where: { id: postId }, data: { deletedAt } });
    const open = (isActive: boolean) =>
      prisma.user.update({
        where: { id: advertiser.userId },
        data: { isActive },
      });
    const suspended = (suspendedUntil: Date | null) =>
      prisma.profile.update({
        where: { id: advertiser.profileId },
        data: { suspendedUntil },
      });
    await deleted(new Date());
    await refused();
    await deleted(null);
    await open(false);
    await refused();
    await open(true);
    await suspended(new Date(Date.now() + 86_400_000));
    expect(await promotedIn()).toEqual([]);
    await refused();
    await suspended(null);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: true,
    });
    expect(await views.recordView(promotionId, stranger)).toEqual({
      success: false,
    });

    expect(
      await prisma.promotion.findUniqueOrThrow({
        where: { id: promotionId },
        select: { reach: true, peopleReached: true },
      }),
    ).toEqual({ reach: 1, peopleReached: 1 });

    // They open it twice: one click, and only theirs.
    expect(await views.recordClick(promotionId, viewerUserId)).toEqual({
      success: true,
    });
    for (const again of [viewerUserId, stranger.userId]) {
      expect(await views.recordClick(promotionId, again)).toEqual({
        success: false,
      });
    }
    expect(
      await prisma.promotion.findUniqueOrThrow({
        where: { id: promotionId },
        select: { clicks: true },
      }),
    ).toEqual({ clicks: 1 });

    // The next day, without being shown it again: not counted.
    await prisma.promotionView.updateMany({
      where: { promotionId },
      data: { day: new Date(Date.now() - 86_400_000) },
    });
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: false,
    });
  });
});
