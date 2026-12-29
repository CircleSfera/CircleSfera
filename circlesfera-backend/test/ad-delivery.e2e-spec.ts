import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdFiguresService } from '../src/ad-campaigns/ad-figures.service.js';
import { AdDeliveryService } from '../src/ad-delivery/ad-delivery.service.js';
import { AdRetentionService } from '../src/ad-delivery/ad-retention.service.js';
import { HiddenAdvertisersService } from '../src/ad-delivery/hidden-advertisers.service.js';
import { ExperimentsService } from '../src/experiments/experiments.service.js';
import { FeedService } from '../src/feed/feed.service.js';
import { FeedPreferencesService } from '../src/feed/feed-preferences.service.js';
import { PaidPostsService } from '../src/feed/paid-posts.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createPost, createProfile } from './factories/index.js';
import { createUser, generateTestSuffix } from './factories/user.factory.js';

// An ad that was paid for reaches the feed and is charged for its views, on
// the real database: a wrong name in a query would make the whole feed fail,
// and views that arrive together must not skip or repeat a cent.
const prisma = new PrismaService(process.env.DATABASE_URL as string);
const delivery = new AdDeliveryService(prisma, {
  decrypt: (text: string) => text,
} as never);
const retention = new AdRetentionService(
  prisma,
  new ExperimentsService(prisma, {
    get: async () => undefined,
    set: async () => undefined,
  } as never),
);
const paidPosts = new PaidPostsService(
  prisma,
  new FeedPreferencesService(prisma),
  delivery,
  retention,
);
const feed = new FeedService(
  prisma,
  { get: async () => undefined, set: async () => undefined } as never,
  {} as never,
  { getInbox: async () => null } as never,
  new FeedPreferencesService(prisma),
  {} as never,
  paidPosts,
  {} as never,
);

describe('Ads of campaigns (e2e)', () => {
  const DAY_MS = 86_400_000;
  const today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
  // A country no one else has, so that only this viewer is reached.
  const country = `zz-${generateTestSuffix()}`;
  const userIds: string[] = [];
  let viewer: { userId: string; profileId: string };
  let shop: { userId: string; profileId: string };

  async function person() {
    const user = await createUser(prisma, {
      dateOfBirth: new Date('1990-03-10T00:00:00Z'),
    });
    userIds.push(user.id);
    const profile = await createProfile(prisma, user.id);
    return { userId: user.id, profileId: profile.id };
  }

  async function advertise(
    change: {
      budgetCents?: number;
      languages?: ('es' | 'en')[];
      topics?: string[];
      status?: 'PAUSED';
    } = {},
  ) {
    const {
      budgetCents = 100_000,
      languages = ['es'],
      topics = [],
      status = 'ACTIVE',
    } = change;
    const { id: postId } = await createPost(prisma, shop.profileId);
    await prisma.post.update({
      where: { id: postId },
      data: { moderationPassedAt: new Date() },
    });
    const campaign = await prisma.adCampaign.create({
      data: {
        profileId: shop.profileId,
        name: 'Spring',
        objective: 'REACH',
        status,
        adSets: {
          create: {
            name: 'Set',
            budgetType: 'DAILY',
            budgetCents,
            startsOn: today,
            endsOn: today,
            countries: [country],
            languages,
            topics,
            placements: ['FEED'],
            ads: {
              create: {
                name: 'Ad',
                postId,
                political: false,
                politicalDeclaredAt: new Date(),
                reviewStatus: 'APPROVED',
              },
            },
          },
        },
      },
      include: { adSets: { include: { ads: true } } },
    });
    const [adSet] = campaign.adSets;
    return { campaign, adSet, ad: adSet.ads[0], postId };
  }

  const shownIn = async () => {
    const page = await feed.getFollowingFeed(viewer.profileId, {
      page: 1,
      limit: 100,
    });
    return (page.data as { id: string; ad?: { id: string } }[]).filter(
      (post) => post.ad,
    );
  };

  beforeAll(async () => {
    viewer = await person();
    await prisma.userSettings.update({
      where: { userId: viewer.userId },
      data: { country },
    });
    for (let at = 0; at < 30; at += 1) {
      await createPost(prisma, viewer.profileId);
    }
    shop = await person();
    await prisma.profile.update({
      where: { id: shop.profileId },
      data: { accountType: 'BUSINESS', verificationLevel: 'BUSINESS' },
    });
    await prisma.companyVerification.create({
      data: {
        profileId: shop.profileId,
        status: 'APPROVED',
        kind: 'COMPANY',
        legalName: 'Acme SL',
        country: 'ES',
        domainToken: `token-${shop.profileId}`,
        decidedAt: new Date(),
      },
    });
  }, 60_000);

  afterAll(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('shows the ad to someone it is aimed at, and counts what they do', async () => {
    await advertise({ status: 'PAUSED' });
    await advertise({ topics: ['travel'] });
    await advertise({ languages: ['en'] });
    const { ad, postId, campaign } = await advertise();

    expect(
      (await delivery.recordView(ad.id, viewer.userId, 'FEED')).success,
    ).toBe(false);
    const shown = await shownIn();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      id: postId,
      isPromoted: true,
      ad: {
        id: ad.id,
        advertiser: 'Acme SL',
        reasons: { language: 'es', country, interests: [], context: false },
      },
    });
    // Read again, it is given once.
    await shownIn();
    expect(await prisma.adImpression.count({ where: { adId: ad.id } })).toBe(1);

    for (const success of [true, true, true, false]) {
      expect(await delivery.recordView(ad.id, viewer.userId, 'FEED')).toEqual({
        success,
      });
    }
    for (const success of [true, false]) {
      expect(await delivery.recordClick(ad.id, viewer.userId, 'FEED')).toEqual({
        success,
      });
    }
    expect(await shownIn()).toEqual([]);
    expect(
      await prisma.adDayStat.findMany({ where: { adId: ad.id } }),
    ).toMatchObject([{ placement: 'FEED', views: 1, clicks: 1 }]);
    await prisma.adCampaign.delete({ where: { id: campaign.id } });
  });

  it('puts among Frames only the ads of Frames that were bought for them', async () => {
    const { ad, adSet, postId, campaign } = await advertise();
    const page = Array.from({ length: 5 }, (_, at) => ({ id: `frame-${at}` }));
    const amongFrames = async () =>
      (
        await paidPosts.among(page, viewer.profileId, 'FRAMES', (where) =>
          prisma.post.findMany({ where, select: { id: true } }),
        )
      ).slice(page.length);
    expect(await amongFrames()).toEqual([]);
    await prisma.adSet.update({
      where: { id: adSet.id },
      data: { placements: ['FEED', 'FRAMES'] },
    });
    // Bought for them, and not a Frame.
    expect(await amongFrames()).toEqual([]);
    await prisma.post.update({
      where: { id: postId },
      data: { type: 'FRAME' },
    });
    expect(await amongFrames()).toMatchObject([
      { id: postId, isPromoted: true, ad: { id: ad.id } },
    ]);
    expect(await delivery.recordView(ad.id, viewer.userId, 'FRAMES')).toEqual({
      success: true,
    });
    expect(
      await prisma.adDayStat.findMany({ where: { adId: ad.id } }),
    ).toMatchObject([{ placement: 'FRAMES', views: 1 }]);
    await prisma.adCampaign.delete({ where: { id: campaign.id } });
  });

  it('charges a cent for every two people, never more than its budget', async () => {
    const { ad, adSet, campaign } = await advertise({ budgetCents: 5 });
    const people: string[] = [];
    for (let at = 0; at < 24; at += 1) people.push((await person()).userId);
    await prisma.userSettings.updateMany({
      where: { userId: { in: people } },
      data: { country },
    });
    for (const userId of people) {
      await delivery.keepGiven([ad.id], userId, 'FEED');
    }
    const answers = await Promise.all(
      people.map((userId) => delivery.recordView(ad.id, userId, 'FEED')),
    );
    expect(answers.filter(({ success }) => success)).toHaveLength(10);
    expect(
      await prisma.adSet.findUniqueOrThrow({ where: { id: adSet.id } }),
    ).toMatchObject({
      viewCount: 10,
      spentCents: 5,
      spentTodayCents: 5,
      // Being seen is no edit of the advertiser's.
      updatedAt: adSet.updatedAt,
    });
    expect(
      await prisma.adCampaign.findUniqueOrThrow({ where: { id: campaign.id } }),
    ).toMatchObject({
      spentCents: 5,
      peopleReached: 10,
      updatedAt: campaign.updatedAt,
    });
    expect(
      await prisma.ad.findUniqueOrThrow({ where: { id: ad.id } }),
    ).toMatchObject({ peopleReached: 10, updatedAt: ad.updatedAt });
  }, 60_000);

  it('charges nothing for one whose post is gone, and counts one given yesterday', async () => {
    const { ad, postId, campaign } = await advertise();
    await prisma.adImpression.create({
      data: {
        adId: ad.id,
        userId: viewer.userId,
        day: new Date(today.getTime() - DAY_MS),
        placement: 'FEED',
      },
    });
    const removed = (deletedAt: Date | null) =>
      prisma.post.update({ where: { id: postId }, data: { deletedAt } });
    await removed(new Date());
    expect(
      (await delivery.recordView(ad.id, viewer.userId, 'FEED')).success,
    ).toBe(false);
    await removed(null);
    expect(
      (await delivery.recordView(ad.id, viewer.userId, 'FEED')).success,
    ).toBe(true);
    expect(
      await prisma.adImpression.findMany({
        where: { adId: ad.id },
        orderBy: { day: 'asc' },
        select: { views: true },
      }),
    ).toEqual([{ views: 0 }, { views: 1 }]);
    await prisma.adCampaign.delete({ where: { id: campaign.id } });
  });

  it('shows nothing of an advertiser the person hid, until they show it again', async () => {
    const hidden = new HiddenAdvertisersService(prisma);
    const { ad, campaign } = await advertise();
    expect(await shownIn()).toHaveLength(1);

    await hidden.hide(viewer.userId, shop.profileId);
    await hidden.hide(viewer.userId, shop.profileId);
    expect(await hidden.list(viewer.userId)).toMatchObject([
      { profileId: shop.profileId },
    ]);
    expect(await shownIn()).toEqual([]);
    expect(
      (await delivery.recordView(ad.id, viewer.userId, 'FEED')).success,
    ).toBe(false);

    await hidden.show(viewer.userId, shop.profileId);
    expect(await shownIn()).toHaveLength(1);
    await prisma.adCampaign.delete({ where: { id: campaign.id } });
  });

  it('tells how many come back a month later, with ads and without', async () => {
    const key = 'ads_withheld';
    const turn = (isEnabled: boolean) =>
      prisma.featureFlag.update({
        where: { key },
        data: { isEnabled, percentage: 10 },
      });
    // Other files read the same switch: it is off again whatever happens.
    const before = await prisma.featureFlag.findUniqueOrThrow({
      where: { key },
    });
    expect(before.isEnabled).toBe(false);
    const { campaign } = await advertise();
    const daysAgo = (days: number) => new Date(today.getTime() - days * DAY_MS);
    const inTheTest = async (startedOn: Date, lastSeenAt: Date) => {
      const { userId } = await person();
      await prisma.user.update({ where: { id: userId }, data: { lastSeenAt } });
      await prisma.adRetention.create({
        data: { userId, withheld: false, percentage: 10, startedOn },
      });
      return userId;
    };
    const cameBack = async (userId: string) =>
      (await prisma.adRetention.findUnique({ where: { userId } }))?.cameBack;
    try {
      await prisma.userExperiment.create({
        data: {
          userId: viewer.userId,
          experimentKey: key,
          variant: 'treatment',
        },
      });
      await turn(true);
      expect(await shownIn()).toEqual([]);
      expect(
        await prisma.adRetention.findUnique({
          where: { userId: viewer.userId },
        }),
      ).toMatchObject({ withheld: true, startedOn: today, cameBack: null });

      const back = await inTheTest(daysAgo(40), daysAgo(10));
      const gone = await inTheTest(daysAgo(40), daysAgo(11));
      const early = await inTheTest(daysAgo(36), daysAgo(1));
      const closed = await inTheTest(daysAgo(40), daysAgo(1));
      const row = await prisma.adRetention.findUniqueOrThrow({
        where: { userId: closed },
      });
      await prisma.user.delete({ where: { id: closed } });
      await retention.countDue();
      expect(await cameBack(back)).toBe(true);
      expect(await cameBack(gone)).toBe(false);
      expect(await cameBack(early)).toBeNull();
      expect(
        await prisma.adRetention.findUnique({ where: { id: row.id } }),
      ).toBeNull();
      const totals = () =>
        prisma.adRetention.findMany({
          where: { userId: null },
          orderBy: { cameBack: 'asc' },
          select: { cameBack: true, people: true, startedOn: true },
        });
      expect(await totals()).toEqual([
        { cameBack: false, people: 1, startedOn: daysAgo(40) },
      ]);

      await turn(false);
      await retention.countDue();
      expect(await cameBack(back)).toBeUndefined();
      // Two did not come back and one did: a total of each, of nobody.
      expect(await totals()).toEqual([
        { cameBack: false, people: 2, startedOn: daysAgo(40) },
        { cameBack: true, people: 1, startedOn: daysAgo(40) },
      ]);
      expect((await retention.results()).withAds).toEqual({
        people: 3,
        counted: 3,
        cameBack: 1,
      });
      expect(await shownIn()).toHaveLength(1);

      // Turned on again it is another test: the same person, counted anew.
      await turn(true);
      expect(await shownIn()).toEqual([]);
      const nobody = { people: 0, counted: 0, cameBack: 0 };
      expect(await retention.results()).toMatchObject({
        withAds: nobody,
        withoutAds: { people: 1, counted: 0, cameBack: 0 },
      });
    } finally {
      await turn(false);
      await prisma.adRetention.deleteMany();
      await prisma.adCampaign.delete({ where: { id: campaign.id } });
    }
  }, 60_000);

  it('tells its owner the figures of a campaign, by ad, place and day', async () => {
    const { ad, campaign } = await advertise();
    const yesterday = new Date(today.getTime() - DAY_MS);
    const of = (day: Date, placement: 'FEED' | 'FRAMES', views: number) => ({
      adId: ad.id,
      day,
      placement,
      views,
      clicks: 2,
      spentCents: views / 2,
    });
    await prisma.adDayStat.createMany({
      data: [
        of(yesterday, 'FEED', 150),
        of(today, 'FEED', 120),
        of(today, 'FRAMES', 40),
      ],
    });
    const people = { data: { peopleReached: 200 } };
    await prisma.ad.update({ where: { id: ad.id }, ...people });
    await prisma.adCampaign.update({ where: { id: campaign.id }, ...people });

    const figures = await new AdFiguresService(prisma).of(shop, campaign.id);
    const all = { views: 310, clicks: 6, spentCents: 155 };
    expect(figures).toMatchObject({
      ...all,
      people: 200,
      byAd: [{ adId: ad.id, people: 200, figures: all }],
      byDay: [
        {
          day: today.toISOString().slice(0, 10),
          figures: { views: 160, clicks: 4, spentCents: 80 },
        },
        {
          day: yesterday.toISOString().slice(0, 10),
          figures: { views: 150, clicks: 2, spentCents: 75 },
        },
      ],
    });
    // Too few in Frames, and the feed would tell how many.
    expect(figures.byPlacement).toHaveLength(2);
    expect(figures.byPlacement).toContainEqual({
      placement: 'FEED',
      figures: null,
    });
    expect(figures.byPlacement).toContainEqual({
      placement: 'FRAMES',
      figures: null,
    });
    await prisma.adCampaign.delete({ where: { id: campaign.id } });
  });

  it('erases who saw an ad 60 days before, once its campaign is over', async () => {
    const { ad, campaign } = await advertise();
    await prisma.adImpression.createMany({
      data: [59, 61].map((days) => ({
        adId: ad.id,
        userId: viewer.userId,
        day: new Date(today.getTime() - days * DAY_MS),
        placement: 'FEED' as const,
        views: 1,
      })),
    });
    const kept = () => prisma.adImpression.count({ where: { adId: ad.id } });
    await delivery.purgeOldImpressions();
    expect(await kept()).toBe(2);
    await prisma.adCampaign.update({
      where: { id: campaign.id },
      data: { status: 'COMPLETED' },
    });
    await delivery.purgeOldImpressions();
    expect(await kept()).toBe(1);
  });
});
