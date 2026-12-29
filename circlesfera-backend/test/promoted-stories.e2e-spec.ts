import type { Prisma } from '@prisma/client';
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
import { StoriesService } from '../src/stories/stories.service.js';
import { StoryStickersService } from '../src/story-stickers/story-stickers.service.js';
import {
  createBlock,
  createFollow,
  createPost,
  createProfile,
} from './factories/index.js';
import { createUser, generateTestSuffix } from './factories/user.factory.js';

// A promoted story is given between stories, asked of a real database: the
// query names the relations of a story, and a wrong name would leave out the
// ads as well.
const prisma = new PrismaService(process.env.DATABASE_URL as string);
const nothing = {} as never;
const stories = new StoriesService(
  prisma,
  nothing,
  nothing,
  nothing,
  nothing,
  new StoryStickersService(prisma, nothing),
  nothing,
);
const feed = new FeedService(
  prisma,
  nothing,
  nothing,
  nothing,
  nothing,
  nothing,
  new PaidPostsService(
    prisma,
    new FeedPreferencesService(prisma),
    new AdDeliveryService(prisma, nothing),
    new AdRetentionService(
      prisma,
      new ExperimentsService(prisma, {
        get: async () => undefined,
        set: async () => undefined,
      } as never),
    ),
  ),
  stories,
);

const HOUR = 3_600_000;

describe('Promoted stories between stories (e2e)', () => {
  // A country no one else has, so that only this viewer is reached.
  const country = `zz-${generateTestSuffix()}`;
  const userIds: string[] = [];
  let viewer: { userId: string; profileId: string };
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
    about: Partial<Prisma.StoryUncheckedCreateInput> = {},
  ) {
    const { id: storyId } = await prisma.story.create({
      data: {
        profileId: by.profileId,
        url: 'https://cdn.example/story.jpg',
        expiresAt: new Date(Date.now() + 24 * HOUR),
        moderationPassedAt: new Date(),
        moderationNote: 'For staff only',
        ...about,
      },
    });
    const { id: promotionId } = await prisma.promotion.create({
      data: {
        userId: by.userId,
        targetType: 'STORY',
        targetId: storyId,
        budgetCents: 1000,
        dailyBudgetCents: 500,
        status: 'ACTIVE',
        chargedAt: new Date(),
        countries: country,
        endDate: new Date(Date.now() + 24 * HOUR),
      },
    });
    return { storyId, promotionId };
  }

  const given = async (watching: string[] = []) =>
    (await feed.betweenStories(viewer.profileId, 10, watching)) as Array<
      Record<string, unknown>
    >;
  const promotedIn = async (watching?: string[]) =>
    (await given(watching)).map(({ promotionId }) => promotionId).sort();

  beforeAll(async () => {
    viewer = await person();
    await prisma.userSettings.update({
      where: { userId: viewer.userId },
      data: { country },
    });
    advertiser = await person();
  }, 60_000);

  afterAll(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('gives it as the tray would, counts its view, and leaves out whatever is not for this person', async () => {
    const { storyId, promotionId } = await promote(advertiser);

    const [story] = await given();
    expect(story).toMatchObject({
      id: storyId,
      isStory: true,
      isPromoted: true,
      promotionId,
      promotionCountries: [country],
      isViewed: false,
      stickers: [],
      profile: { id: advertiser.profileId },
    });
    for (const kept of ['media', 'ad', 'moderationNote']) {
      expect(story).not.toHaveProperty(kept);
    }
    expect(story?.profile).not.toHaveProperty('isAccountBanned');
    // Already among those being watched, or for an app that knows none.
    expect(await promotedIn([storyId])).toEqual([]);
    expect(await feed.betweenStories(viewer.profileId, 10)).toEqual([]);

    // Each kept from this person for a reason of its own.
    await promote(advertiser, { isCloseFriendsOnly: true });
    await promote(advertiser, { moderationPassedAt: null });
    await promote(advertiser, { moderationStatus: 'FLAGGED' });
    await promote(advertiser, { deletedAt: new Date() });
    await promote(advertiser, { expiresAt: new Date(Date.now() - HOUR) });
    await promote(advertiser, { scheduledStatus: 'SCHEDULED' });
    await promote(viewer);
    const others = await Promise.all(Array.from({ length: 6 }, person));
    for (const other of others) await promote(other);
    const [followed, blocker, blocked, muted, hidden, nowPrivate] =
      others as Array<typeof viewer>;
    await createFollow(prisma, viewer.profileId, followed!.profileId);
    await createBlock(prisma, blocker!.profileId, viewer.profileId);
    await createBlock(prisma, viewer.profileId, blocked!.profileId);
    await prisma.mute.create({
      data: { muterId: viewer.profileId, mutedId: muted!.profileId },
    });
    await new HiddenAdvertisersService(prisma).hide(
      viewer.userId,
      hidden!.profileId,
    );
    await prisma.profile.update({
      where: { id: nowPrivate!.profileId },
      data: { privacyLevel: 'PRIVATE' },
    });
    expect(await promotedIn()).toEqual([promotionId]);

    // The view of the promotion is one, and that of the story another.
    const views = new RecordPromotionInteractionUseCase(prisma);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: true,
    });
    expect(await prisma.storyView.count({ where: { storyId } })).toBe(0);
    await stories.view(storyId, viewer.profileId);
    expect((await given())[0]).toMatchObject({ isViewed: true });
    expect(await views.recordClick(promotionId, viewer.userId)).toEqual({
      success: true,
    });
    await prisma.story.update({
      where: { id: storyId },
      data: { expiresAt: new Date() },
    });
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: false,
    });
    expect(
      await prisma.promotion.findUniqueOrThrow({
        where: { id: promotionId },
        select: { reach: true, clicks: true },
      }),
    ).toEqual({ reach: 1, clicks: 1 });
  });

  it('gives one that shares a post only to who may be shown that post for money', async () => {
    const author = await person();
    const { id: postId } = await createPost(prisma, author.profileId);
    const post = (data: Prisma.PostUpdateInput) =>
      prisma.post.update({ where: { id: postId }, data });
    const allows = (
      contentPreference: 'GENERAL' | 'MATURE',
      blurSensitiveContent: boolean,
    ) =>
      prisma.userSettings.update({
        where: { userId: viewer.userId },
        data: { contentPreference, blurSensitiveContent },
      });
    const { promotionId } = await promote(author, {
      stickers: { create: { kind: 'POST', settings: { postId } } },
    });
    const isGiven = async () => (await promotedIn()).includes(promotionId);

    await post({ moderationPassedAt: new Date() });
    expect(await isGiven()).toBe(true);

    await post({ contentRating: 'MATURE' });
    await allows('GENERAL', false);
    expect(await isGiven()).toBe(false);
    await allows('MATURE', true);
    expect(await isGiven()).toBe(false);
    await allows('MATURE', false);
    expect(await isGiven()).toBe(true);

    // Under review its card is still there; hidden or removed it is not.
    await post({ moderationStatus: 'FLAGGED' });
    expect(await isGiven()).toBe(false);
    for (const moderationStatus of ['HIDDEN', 'REMOVED'] as const) {
      await post({ moderationStatus });
      expect(await isGiven()).toBe(true);
    }
  });

  it('neither gives nor charges one that shares a post its viewer could not be shown for money', async () => {
    // The story is of one person, and the post it shares of another.
    const [teller, author] = await Promise.all([person(), person()]);
    const { id: postId } = await createPost(prisma, author.profileId, {
      caption: 'A Lighthouse',
    });
    const post = (data: Prisma.PostUpdateInput) =>
      prisma.post.update({ where: { id: postId }, data });
    await post({ moderationPassedAt: new Date() });
    const { promotionId } = await promote(teller, {
      stickers: { create: { kind: 'POST', settings: { postId } } },
    });
    const views = new RecordPromotionInteractionUseCase(prisma);
    const isGiven = async () => (await promotedIn()).includes(promotionId);
    const refused = async () => {
      expect(await isGiven()).toBe(false);
      expect(await views.recordView(promotionId, viewer)).toEqual({
        success: false,
      });
    };
    const own = { profileId: viewer.profileId };
    const suspended = (suspendedUntil: Date | null) =>
      prisma.profile.update({
        where: { id: author.profileId },
        data: { suspendedUntil },
      });
    // Given before any of it, so only what came later refuses the view.
    expect(await isGiven()).toBe(true);

    for (const [blocker, blocked] of [
      [viewer, author],
      [author, viewer],
    ] as const) {
      await createBlock(prisma, blocker.profileId, blocked.profileId);
      await refused();
      await prisma.block.deleteMany({
        where: { blockerId: blocker.profileId, blockedId: blocked.profileId },
      });
    }
    const muting = { muterId: viewer.profileId, mutedId: author.profileId };
    await prisma.mute.create({ data: muting });
    await refused();
    await prisma.mute.deleteMany({ where: muting });
    await prisma.feedHiddenPost.create({ data: { ...own, postId } });
    await refused();
    await prisma.feedHiddenPost.deleteMany({ where: own });
    await prisma.feedHiddenAuthor.create({
      data: { ...own, authorId: author.profileId },
    });
    await refused();
    await prisma.feedHiddenAuthor.deleteMany({ where: own });
    await prisma.feedMutedKeyword.create({
      data: { ...own, keyword: 'lighthouse' },
    });
    await refused();
    await prisma.feedMutedKeyword.deleteMany({ where: own });
    await suspended(new Date(Date.now() + HOUR));
    await refused();
    await suspended(null);
    await post({ moderationStatus: 'FLAGGED' });
    await refused();
    await post({ moderationStatus: 'VISIBLE' });

    expect(await isGiven()).toBe(true);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: true,
    });
  });

  it('neither gives nor charges it once its author is blocked, muted, hidden, suspended or blocks this person, or they mute a word on it', async () => {
    const author = await person();
    const { promotionId } = await promote(author, {
      stickers: {
        create: {
          kind: 'POLL',
          settings: { question: 'A Volcano?', options: ['Yes', 'No'] },
        },
      },
    });
    const views = new RecordPromotionInteractionUseCase(prisma);
    const isGiven = async () => (await promotedIn()).includes(promotionId);
    const between = (one: typeof viewer, other: typeof viewer) => ({
      blockerId: one.profileId,
      blockedId: other.profileId,
    });
    const muting = { muterId: viewer.profileId, mutedId: author.profileId };
    const muted = (expiresAt: Date | null) =>
      prisma.mute.upsert({
        where: { muterId_mutedId: muting },
        create: { ...muting, expiresAt },
        update: { expiresAt },
      });
    const suspended = (suspendedUntil: Date | null) =>
      prisma.profile.update({
        where: { id: author.profileId },
        data: { suspendedUntil },
      });
    const refused = async () => {
      expect(await isGiven()).toBe(false);
      expect(await views.recordView(promotionId, viewer)).toEqual({
        success: false,
      });
    };
    // Given before any of it, so only what came later refuses the view.
    expect(await isGiven()).toBe(true);

    for (const block of [between(viewer, author), between(author, viewer)]) {
      await createBlock(prisma, block.blockerId, block.blockedId);
      await refused();
      await prisma.block.delete({ where: { blockerId_blockedId: block } });
    }
    const own = { profileId: viewer.profileId };
    await prisma.feedHiddenAuthor.create({
      data: { ...own, authorId: author.profileId },
    });
    await refused();
    await prisma.feedHiddenAuthor.deleteMany({ where: own });
    await prisma.feedMutedKeyword.create({
      data: { ...own, keyword: 'volcano' },
    });
    await refused();
    await prisma.feedMutedKeyword.deleteMany({ where: own });
    await muted(null);
    await refused();
    await muted(new Date(Date.now() + HOUR));
    await refused();
    await muted(new Date(Date.now() - HOUR));
    await suspended(new Date(Date.now() + HOUR));
    await refused();
    await suspended(new Date(Date.now() - HOUR));

    // The mute and the suspension are over.
    expect(await isGiven()).toBe(true);
    expect(await views.recordView(promotionId, viewer)).toEqual({
      success: true,
    });
  });
});
