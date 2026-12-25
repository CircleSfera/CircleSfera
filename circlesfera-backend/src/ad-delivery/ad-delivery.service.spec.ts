import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type FakeAd,
  FakeAdCampaigns,
  type FakeAdSet,
  type FakeCampaign,
  type FakePost,
  NOT_REVIEWED,
} from '../common/testing/fake-ad-campaigns.js';
import { AdDeliveryService, type AdViewer } from './ad-delivery.service.js';
import {
  adBudgetOfDay,
  adViewCostCents,
  isOnPace,
  mayStillSpend,
} from './ad-pacing.js';
import { byTurns, inTurnByBudget } from './ad-turn.js';

const day = (text: string) => new Date(`${text}T00:00:00.000Z`);
const NOON = new Date('2026-03-10T12:00:00.000Z');
const LATE = new Date('2026-03-10T23:30:00.000Z');
const TODAY = day('2026-03-10');
// A day on which posts have topics and ads may be chosen by them.
const TOPICS_IN_FORCE = day('2027-01-20');

describe('AdDeliveryService', () => {
  let db: FakeAdCampaigns;
  let service: AdDeliveryService;

  // A post that may be advertised.
  const postOf = (id: string, change: object = {}) =>
    ({
      id,
      profileId: 'somebody',
      visibility: 'PUBLIC',
      scheduledStatus: 'PUBLISHED',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: TODAY,
      deletedAt: null,
      archivedAt: null,
      topic: null,
      ...change,
    }) as unknown as FakePost;

  // An ad on the air, of an advertiser of its own unless one is named.
  function onTheAir(
    change: {
      shop?: string;
      ad?: Partial<FakeAd>;
      adSet?: Partial<FakeAdSet>;
      campaign?: Partial<FakeCampaign>;
      company?: object | null;
      profile?: object;
      post?: Partial<FakePost>;
    } = {},
  ) {
    const n = db.ads.length + 1;
    const shop = change.shop ?? `shop-${n}`;
    if (!db.profiles.some(({ id }) => id === shop)) {
      db.profiles.push({
        id: shop,
        userId: `owner-of-${shop}`,
        accountType: 'BUSINESS',
        verificationLevel: 'BUSINESS',
        privacyLevel: 'PUBLIC',
        isAccountBanned: false,
        suspendedUntil: null,
        ...change.profile,
      });
      if (change.company !== null) {
        db.companies.push({
          profileId: shop,
          status: 'APPROVED',
          legalName: `Company ${shop}`,
          country: 'ES',
          taxId: null,
          registrationNumber: null,
          domain: null,
          ...change.company,
        });
      }
    }
    const campaign: FakeCampaign = {
      ...db.stamp(),
      profileId: shop,
      name: 'Spring',
      objective: 'REACH',
      status: 'ACTIVE',
      disputedAt: null,
      spentCents: 0,
      ...change.campaign,
    };
    db.campaigns.push(campaign);
    const adSet: FakeAdSet = {
      ...db.stamp(),
      campaignId: campaign.id,
      name: 'Set',
      budgetType: 'DAILY',
      budgetCents: 1000,
      startsOn: day('2026-03-09'),
      endsOn: day('2026-03-12'),
      countries: [],
      languages: ['es'],
      topics: [],
      placements: ['FEED'],
      spentCents: 0,
      ...change.adSet,
    };
    db.adSets.push(adSet);
    const ad: FakeAd = {
      ...db.stamp(),
      adSetId: adSet.id,
      name: 'Ad',
      postId: `ad-post-${n}`,
      destinationUrl: null,
      payerName: null,
      political: false,
      politicalDeclaredAt: TODAY,
      ...NOT_REVIEWED,
      reviewStatus: 'APPROVED',
      ...change.ad,
    };
    db.ads.push(ad);
    if (ad.postId) {
      db.posts.push(postOf(ad.postId, { profileId: shop, ...change.post }));
    }
    return { campaign, adSet, ad };
  }

  const viewer = (change: Partial<AdViewer> = {}): AdViewer => ({
    profileId: 'viewer',
    userId: 'eva',
    language: 'es',
    country: 'ES',
    interests: [],
    objects: false,
    ...change,
  });
  const page = ['page-1', 'page-2'];
  const shownTo = async (who = viewer(), now = NOON) =>
    (await service.candidates(who, 'FEED', page, now)).map(({ ad }) => ad.id);
  const give = (adId: string, userId = 'eva', now = NOON) =>
    service.keepGiven([adId], userId, 'FEED', now);
  const see = (adId: string, userId = 'eva', now = NOON) =>
    service.recordView(adId, userId, 'FEED', now);
  // As many people as asked see an ad, one after another.
  const seenByPeople = async (adId: string, people: number, now = NOON) => {
    let counted = 0;
    for (let i = 0; i < people; i++) {
      const userId = `person-${now.toISOString()}-${i}`;
      db.users.push({ id: userId, dateOfBirth: day('1990-01-01') });
      await give(adId, userId, now);
      if ((await see(adId, userId, now)).success) counted++;
    }
    return counted;
  };

  beforeEach(() => {
    db = new FakeAdCampaigns();
    db.users.push(
      { id: 'eva', dateOfBirth: day('1990-01-01') },
      { id: 'young', dateOfBirth: day('2010-01-01') },
      { id: 'no-date', dateOfBirth: null },
    );
    service = new AdDeliveryService(
      db.prisma() as never,
      { decrypt: (text: string) => text } as never,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('which ads may go on a page', () => {
    it('gives the post with who it is for, who pays, where it leads and why', async () => {
      const { ad } = onTheAir({
        campaign: { objective: 'LINK_CLICKS' },
        ad: { destinationUrl: 'https://acme.es/', payerName: 'Acme Group' },
        adSet: { countries: ['PT', 'ES'] },
      });
      expect(await service.candidates(viewer(), 'FEED', page, NOON)).toEqual([
        {
          postId: ad.postId,
          advertiserId: 'shop-1',
          ad: {
            id: ad.id,
            placement: 'FEED',
            objective: 'LINK_CLICKS',
            advertiser: 'Company shop-1',
            payer: 'Acme Group',
            destinationUrl: 'https://acme.es/',
            reasons: {
              language: 'es',
              country: 'ES',
              interests: [],
              context: false,
            },
          },
        },
      ]);
    });

    it('is shown only to people who use the app in its language, also to whoever objects', async () => {
      const inSpanish = onTheAir({ adSet: { languages: ['es'] } }).ad.id;
      const inEnglish = onTheAir({ adSet: { languages: ['en'] } }).ad.id;
      const inBoth = onTheAir({ adSet: { languages: ['es', 'en'] } }).ad.id;
      const ofBefore = onTheAir({ adSet: { languages: [] } }).ad.id;
      for (const objects of [false, true]) {
        expect((await shownTo(viewer({ objects }))).sort()).toEqual(
          [inSpanish, inBoth, ofBefore].sort(),
        );
        expect(
          (await shownTo(viewer({ objects, language: 'en' }))).sort(),
        ).toEqual([inEnglish, inBoth, ofBefore].sort());
      }
      // The language is a reason only for one that is not for everybody.
      const given = await service.candidates(viewer(), 'FEED', page, NOON);
      expect(
        Object.fromEntries(given.map(({ ad }) => [ad.id, ad.reasons.language])),
      ).toEqual({ [inSpanish]: 'es', [inBoth]: null, [ofBefore]: null });
    });

    it.each<[string, Parameters<typeof onTheAir>[0]]>([
      ['waits for review', { ad: { reviewStatus: 'PENDING' } }],
      ['was rejected', { ad: { reviewStatus: 'REJECTED' } }],
      ['lost its post', { ad: { postId: null } }],
      ['shows a post its author deleted', { post: { deletedAt: NOON } }],
      [
        'shows a post kept from everyone',
        { post: { visibility: 'FOLLOWERS' } },
      ],
      ['shows a post already on the page', { ad: { postId: 'page-2' } }],
      ['is of a campaign in review', { campaign: { status: 'IN_REVIEW' } }],
      ['is of a paused campaign', { campaign: { status: 'PAUSED' } }],
      ['is of an ended campaign', { campaign: { status: 'COMPLETED' } }],
      ['is of a disputed campaign', { campaign: { disputedAt: NOON } }],
      ['starts tomorrow', { adSet: { startsOn: day('2026-03-11') } }],
      ['ended yesterday', { adSet: { endsOn: day('2026-03-09') } }],
      ['is for another place', { adSet: { placements: ['STORIES'] } }],
      ['is for another country', { adSet: { countries: ['PT'] } }],
      ['is for a topic nobody watches', { adSet: { topics: ['travel'] } }],
      ['spent all it had', { adSet: { spentCents: 4000 } }],
      [
        'spent what the day had',
        { adSet: { spendDay: TODAY, spentTodayCents: 1000, spentCents: 1000 } },
      ],
      ['is of the person who looks', { profile: { userId: 'eva' } }],
      ['is of a banned Profile', { profile: { isAccountBanned: true } }],
      [
        'is of a suspended Profile',
        { profile: { suspendedUntil: day('2026-04-01') } },
      ],
      ['is of a closed account', { profile: { user: { isActive: false } } }],
      [
        'is of a Profile without the plan',
        { profile: { verificationLevel: 'VERIFIED' } },
      ],
      ['is of a company not verified', { company: null }],
    ])('leaves out one that %s', async (_, change) => {
      const { ad: running } = onTheAir();
      onTheAir(change);
      expect(await shownTo()).toEqual([running.id]);
    });

    it('runs on its first and its last day, both included', async () => {
      const { ad } = onTheAir({
        adSet: { startsOn: TODAY, endsOn: TODAY },
      });
      expect(await shownTo(viewer(), LATE)).toEqual([ad.id]);
      expect(await shownTo(viewer(), day('2026-03-11'))).toEqual([]);
    });

    it('reaches nobody by what they are watching before topics are in force', async () => {
      onTheAir({ adSet: { topics: ['travel'] } });
      db.posts.push(postOf('page-1', { topic: 'travel' }));
      vi.useFakeTimers({
        toFake: ['Date'],
        now: day('2027-01-20').getTime() - 1,
      });
      expect(await shownTo()).toEqual([]);
      expect(await shownTo(viewer({ interests: ['travel'] }))).toHaveLength(1);
      vi.setSystemTime(TOPICS_IN_FORCE);
      expect(await shownTo()).toHaveLength(1);
    });

    it('reaches by the interests a person chose and by what they are watching', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: TOPICS_IN_FORCE });
      const { ad } = onTheAir({ adSet: { topics: ['travel', 'fashion'] } });
      const why = async (who: AdViewer) =>
        (await service.candidates(who, 'FEED', page, NOON)).map(
          (one) => one.ad.reasons,
        );
      expect(await why(viewer({ interests: ['fashion', 'music'] }))).toEqual([
        {
          language: 'es',
          country: null,
          interests: ['fashion'],
          context: false,
        },
      ]);
      db.posts.push(postOf('page-1', { topic: 'travel' }));
      expect(await why(viewer())).toEqual([
        {
          language: 'es',
          country: null,
          interests: [],
          context: true,
        },
      ]);
      // Of one they chose too, only that they chose it: the two together
      // would tell what the post is about.
      expect(await why(viewer({ interests: ['travel'] }))).toEqual([
        {
          language: 'es',
          country: null,
          interests: ['travel'],
          context: false,
        },
      ]);
      expect(ad.postId).toBe('ad-post-1');
    });

    it('shows whoever objects only what is aimed at everyone, and reads nothing of what they watch', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: TOPICS_IN_FORCE });
      const { ad: forAll } = onTheAir();
      onTheAir({ adSet: { countries: ['ES'] } });
      onTheAir({ adSet: { topics: ['travel'] } });
      db.posts.push(postOf('page-1', { topic: 'travel' }));
      const objects = viewer({ objects: true, interests: ['travel'] });
      expect(await shownTo(objects)).toEqual([forAll.id]);
      expect(await shownTo()).toHaveLength(3);
    });

    it('is not given to someone who saw it as often as a day allows', async () => {
      const { ad } = onTheAir();
      await give(ad.id);
      for (let i = 0; i < 2; i++) await see(ad.id);
      expect(await shownTo()).toEqual([ad.id]);
      await see(ad.id);
      expect(await shownTo()).toEqual([]);
      expect((await see(ad.id)).success).toBe(false);
      expect(await shownTo(viewer(), day('2026-03-11'))).toEqual([ad.id]);
    });

    it('says of whom each ad is, and gives every one of theirs: one may not be shown', async () => {
      onTheAir({ shop: 'acme' });
      onTheAir({ shop: 'acme' });
      onTheAir({ shop: 'other' });
      const given = await service.candidates(viewer(), 'FEED', page, NOON);
      expect(given.map((one) => one.advertiserId).sort()).toEqual([
        'acme',
        'acme',
        'other',
      ]);
    });

    it('gives none of an advertiser the person hid, nor charges one already given', async () => {
      const { ad, adSet } = onTheAir({ shop: 'acme' });
      const other = onTheAir();
      await give(ad.id);
      db.hiddenAdvertisers.push(
        { id: 'h1', userId: 'eva', profileId: 'acme' },
        { id: 'h2', userId: 'somebody-else', profileId: 'shop-2' },
      );
      expect(await shownTo()).toEqual([other.ad.id]);
      expect(await see(ad.id)).toEqual({ success: false });
      expect(adSet.viewCount ?? 0).toBe(0);
    });

    it('puts among Frames only Frames, of ad sets bought for them', async () => {
      const both = { adSet: { placements: ['FEED', 'FRAMES'] } } as const;
      onTheAir({ post: { type: 'FRAME' } as never });
      onTheAir({ ...both, post: { type: 'POST' } as never } as never);
      const { ad } = onTheAir({
        ...both,
        post: { type: 'FRAME' } as never,
      } as never);
      const among = async (placement: 'FEED' | 'FRAMES') =>
        (await service.candidates(viewer(), placement, page, NOON)).map(
          (one) => one.ad.id,
        );
      expect(await among('FRAMES')).toEqual([ad.id]);
      expect(await among('FEED')).toHaveLength(3);
    });

    it('leaves room for the others, however many ads one advertiser has', async () => {
      const { adSet } = onTheAir({ shop: 'large' });
      for (let i = 0; i < 60; i++) {
        const { ad } = onTheAir({ shop: 'large' });
        // All in one set, so they share its budget.
        ad.adSetId = adSet.id;
      }
      const { ad: small } = onTheAir({ shop: 'small' });
      let first = 0;
      for (let i = 0; i < 200; i++) {
        const given = await service.candidates(
          viewer(),
          'FEED',
          [`p-${i}`],
          NOON,
        );
        const theirs = given.filter((one) => one.advertiserId === 'large');
        expect(theirs).toHaveLength(3);
        expect(given.map((one) => one.ad.id)).toContain(small.id);
        if (given[0].ad.id === small.id) first++;
      }
      // The same budget left, so the first place as often.
      expect(first / 200).toBeGreaterThan(0.35);
      expect(first / 200).toBeLessThan(0.65);
    });

    it('gives no place of the page to ads of a company that lost its mark', async () => {
      for (let i = 0; i < 40; i++) onTheAir({ company: null });
      const { ad } = onTheAir({ adSet: { budgetCents: 1 } });
      expect(await shownTo()).toEqual([ad.id]);
    });

    it('looks further when none of the first ones can be shown', async () => {
      for (let i = 0; i < 400; i++) onTheAir({ company: null });
      const { ad } = onTheAir({ adSet: { budgetCents: 1 } });
      expect(await shownTo()).toEqual([ad.id]);
    });

    it('reads the ads of a few ad sets, however many are on the air', async () => {
      for (let i = 0; i < 300; i++) onTheAir();
      const prisma = db.prisma();
      const read = vi.spyOn(prisma.ad, 'findMany');
      const counted = new AdDeliveryService(
        prisma as never,
        { decrypt: (text: string) => text } as never,
      );
      const given = await counted.candidates(viewer(), 'FEED', page, NOON);
      expect(given).toHaveLength(30);
      expect(read).toHaveBeenCalledTimes(1);
      const [[{ where }]] = read.mock.calls as unknown as [
        [{ where: { AND: [{ adSetId: { in: string[] } }] } }],
      ];
      expect(where.AND[0].adSetId.in.length).toBeLessThanOrEqual(60);
    });

    it('stops once each advertiser has all the ads it may, however many sets they have', async () => {
      for (let i = 0; i < 400; i++) onTheAir({ shop: `shop-${i % 4}` });
      const prisma = db.prisma();
      const read = vi.spyOn(prisma.ad, 'findMany');
      const counted = new AdDeliveryService(
        prisma as never,
        { decrypt: (text: string) => text } as never,
      );
      const given = await counted.candidates(viewer(), 'FEED', page, NOON);
      expect(given).toHaveLength(12);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('keeps the turn of an ad set for its next ad when one cannot be shown', async () => {
      const { adSet } = onTheAir({
        shop: 'large',
        adSet: { budgetCents: 100_000 },
      });
      onTheAir({ shop: 'large' }).ad.adSetId = adSet.id;
      for (let i = 0; i < 40; i++) onTheAir();
      let together = 0;
      for (let i = 0; i < 100; i++) {
        const given = await service.candidates(
          viewer(),
          'FEED',
          [`p-${i}`],
          NOON,
        );
        const places = given.flatMap((one, at) =>
          one.advertiserId === 'large' ? [at] : [],
        );
        if (places.length === 2 && places[1] === places[0] + 1) together++;
      }
      expect(together).toBeGreaterThan(95);
    });

    it('gives an ad set no more turns for having more ads', async () => {
      const { adSet } = onTheAir({ shop: 'many' });
      for (let i = 0; i < 9; i++) {
        onTheAir({ shop: 'many' }).ad.adSetId = adSet.id;
      }
      // Left without ads, these sets take no place.
      const { ad: only } = onTheAir({ shop: 'one' });
      let first = 0;
      for (let i = 0; i < 400; i++) {
        const [one] = await service.candidates(
          viewer(),
          'FEED',
          [`p-${i}`],
          NOON,
        );
        if (one.ad.id === only.id) first++;
      }
      expect(first / 400).toBeGreaterThan(0.4);
      expect(first / 400).toBeLessThan(0.6);
    });

    it('reads the companies of a page at once, however many there are', async () => {
      for (let i = 0; i < 12; i++) onTheAir();
      const prisma = db.prisma();
      const read = vi.spyOn(prisma.companyVerification, 'findMany');
      const counted = new AdDeliveryService(
        prisma as never,
        { decrypt: (text: string) => text } as never,
      );
      expect(
        await counted.candidates(viewer(), 'FEED', page, NOON),
      ).toHaveLength(12);
      expect(read).toHaveBeenCalledTimes(1);
    });
  });

  const shopOf = ({ campaign }: { campaign: FakeCampaign }) =>
    db.profiles.find(({ id }) => id === campaign.profileId) as Record<
      string,
      unknown
    >;
  const postOfAd = ({ ad }: { ad: FakeAd }) =>
    db.posts.find(({ id }) => id === ad.postId) as unknown as Record<
      string,
      unknown
    >;

  describe('a view', () => {
    it('counts and costs once a day for each person, a cent every two', async () => {
      const { ad, adSet, campaign } = onTheAir();
      await give(ad.id);
      expect(await see(ad.id)).toEqual({ success: true });
      expect(await see(ad.id)).toEqual({ success: true });
      expect(adSet).toMatchObject({ viewCount: 1, spentCents: 0 });
      expect(await seenByPeople(ad.id, 3)).toBe(3);
      expect(adSet).toMatchObject({
        viewCount: 4,
        spentCents: 2,
        spentTodayCents: 2,
      });
      expect(campaign).toMatchObject({ spentCents: 2, peopleReached: 4 });
      expect(db.dayStats).toMatchObject([
        { adId: ad.id, day: TODAY, placement: 'FEED', views: 4, spentCents: 2 },
      ]);
    });

    it('of the same person another day costs again, and reaches nobody new', async () => {
      const { ad, campaign, adSet } = onTheAir();
      await give(ad.id);
      await see(ad.id);
      const tomorrow = day('2026-03-11');
      // Not given to them that day yet: what they saw yesterday is no leave.
      expect((await see(ad.id, 'eva', tomorrow)).success).toBe(false);
      await give(ad.id, 'eva', tomorrow);
      await see(ad.id, 'eva', tomorrow);
      expect(adSet).toMatchObject({
        viewCount: 2,
        spentCents: 1,
        spentTodayCents: 1,
        spendDay: tomorrow,
      });
      expect(ad).toMatchObject({ peopleReached: 1 });
      expect(campaign).toMatchObject({ peopleReached: 1 });
    });

    it('reaches a person once though they see two ads of the campaign', async () => {
      const { ad, adSet, campaign } = onTheAir();
      const other = { ...ad, ...db.stamp(), postId: 'other-post' };
      db.ads.push(other);
      db.posts.push(postOf('other-post', { profileId: 'shop-1' }));
      expect(other.adSetId).toBe(adSet.id);
      for (const { id } of [ad, other]) {
        await give(id);
        await see(id);
      }
      expect(campaign).toMatchObject({ peopleReached: 1 });
      expect(ad).toMatchObject({ peopleReached: 1 });
      expect(other).toMatchObject({ peopleReached: 1 });
    });

    it('of a page given before midnight counts after it', async () => {
      const { ad } = onTheAir();
      await give(ad.id, 'eva', LATE);
      const after = new Date('2026-03-11T00:05:00.000Z');
      expect(await see(ad.id, 'eva', after)).toEqual({ success: true });
      expect(db.dayStats).toMatchObject([{ day: day('2026-03-11'), views: 1 }]);
    });

    it.each<[string, (made: ReturnType<typeof onTheAir>) => void]>([
      [
        'whose campaign was cancelled',
        (m) => (m.campaign.status = 'CANCELLED'),
      ],
      ['whose payment is disputed', (m) => (m.campaign.disputedAt = NOON)],
      ['sent back to review', (m) => (m.ad.reviewStatus = 'PENDING')],
      [
        'whose last day has passed',
        (m) => (m.adSet.endsOn = day('2026-03-09')),
      ],
      ['with no budget left', (m) => (m.adSet.spentCents = 4000)],
      ['whose post was removed', (m) => (postOfAd(m).deletedAt = NOON)],
      ['whose post was archived', (m) => (postOfAd(m).archivedAt = NOON)],
      [
        'whose account was closed',
        (m) => (shopOf(m).user = { isActive: false }),
      ],
      ['whose Profile was banned', (m) => (shopOf(m).isAccountBanned = true)],
      [
        'whose Profile was suspended',
        (m) => (shopOf(m).suspendedUntil = day('2026-04-01')),
      ],
      [
        'whose Profile lost its plan',
        (m) => (shopOf(m).verificationLevel = 'BASIC'),
      ],
      ['whose company lost its mark', () => (db.companies = [])],
    ])('does nothing of an ad %s since it was given', async (_, stop) => {
      const made = onTheAir();
      await give(made.ad.id);
      stop(made);
      const { spentCents } = made.adSet;
      expect(await see(made.ad.id)).toEqual({ success: false });
      expect(made.adSet.spentCents).toBe(spentCents);
      expect(db.dayStats).toEqual([]);
    });

    it.each([
      ['nobody was given it', 'eva', false],
      ['is under 18', 'young', true],
      ['has no date of birth', 'no-date', true],
      ['pays for it', 'owner-of-shop-1', true],
    ])('does nothing when the person %s', async (_, userId, isGiven) => {
      const { ad, adSet } = onTheAir();
      db.users.push({
        id: 'owner-of-shop-1',
        dateOfBirth: day('1990-01-01'),
      });
      if (isGiven) await give(ad.id, userId);
      expect(await see(ad.id, userId)).toEqual({ success: false });
      expect(adSet.viewCount ?? 0).toBe(0);
    });

    it.each([
      ['language', { languages: ['en' as const] }],
      ['country', { countries: ['FR'] }],
    ])(
      'does nothing once it is of another %s than the person',
      async (_, aimed) => {
        const { ad, adSet } = onTheAir();
        await give(ad.id);
        Object.assign(adSet, aimed);
        expect(await see(ad.id)).toEqual({ success: false });
        expect(adSet.viewCount ?? 0).toBe(0);
        Object.assign(adSet, { languages: ['es'], countries: [] });
        expect(await see(ad.id)).toEqual({ success: true });
      },
    );

    it('chosen by its topics does nothing once the person objects to it', async () => {
      const { ad, adSet } = onTheAir({ adSet: { topics: ['travel'] } });
      const ofEveryone = onTheAir();
      await give(ad.id);
      await give(ofEveryone.ad.id);
      const eva = db.users.find(({ id }) => id === 'eva');
      Object.assign(eva ?? {}, { adContextObjection: { userId: 'eva' } });
      expect(await see(ad.id)).toEqual({ success: false });
      expect(adSet.viewCount ?? 0).toBe(0);
      expect(await see(ofEveryone.ad.id)).toEqual({ success: true });
    });

    it('never spends more than the day has, nor than the campaign paid', async () => {
      const { ad, adSet, campaign } = onTheAir({
        adSet: { budgetCents: 3, startsOn: TODAY, endsOn: day('2026-03-11') },
      });
      expect(await seenByPeople(ad.id, 20)).toBe(6);
      expect(adSet.spentCents).toBe(3);
      expect(await seenByPeople(ad.id, 20, day('2026-03-11'))).toBe(6);
      expect(adSet.spentCents).toBe(6);
      expect(campaign.spentCents).toBe(6);
    });

    it('that waited for its turn past midnight is of the new day', async () => {
      vi.useFakeTimers({
        toFake: ['Date'],
        now: new Date('2026-03-10T23:59:59.000Z'),
      });
      const { ad, adSet } = onTheAir({
        adSet: {
          viewCount: 9,
          spentCents: 4,
          spendDay: day('2026-03-11'),
          spentTodayCents: 4,
        },
      });
      await service.keepGiven([ad.id], 'eva', 'FEED');
      const prisma = db.prisma();
      const waits = new AdDeliveryService(
        {
          ...prisma,
          $transaction: (run: (tx: unknown) => Promise<unknown>) => {
            vi.setSystemTime(new Date('2026-03-11T00:00:01.000Z'));
            return prisma.$transaction(run as never);
          },
        } as never,
        { decrypt: (text: string) => text } as never,
      );
      expect((await waits.recordView(ad.id, 'eva', 'FEED')).success).toBe(true);
      // The spend of the new day goes on, not from zero.
      expect(adSet).toMatchObject({
        spendDay: day('2026-03-11'),
        spentTodayCents: 5,
      });
    });

    it('seen again waits for nobody: only the first one holds the campaign', async () => {
      const { ad } = onTheAir();
      await give(ad.id);
      const prisma = db.prisma();
      const transaction = vi.fn((run: (tx: unknown) => Promise<unknown>) =>
        prisma.$transaction(run as never),
      );
      const counted = new AdDeliveryService(
        { ...prisma, $transaction: transaction } as never,
        { decrypt: (text: string) => text } as never,
      );
      for (let i = 0; i < 3; i++)
        await counted.recordView(ad.id, 'eva', 'FEED', NOON);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(db.impressions).toMatchObject([{ views: 3 }]);
    });

    it('of many people at once never spends more than there is', async () => {
      const { ad, adSet, campaign } = onTheAir({
        adSet: { budgetCents: 2, startsOn: TODAY, endsOn: TODAY },
      });
      const people = Array.from({ length: 12 }, (_, i) => `at-once-${i}`);
      for (const id of people) {
        db.users.push({ id, dateOfBirth: day('1990-01-01') });
        await give(ad.id, id);
      }
      const answers = await Promise.all(people.map((id) => see(ad.id, id)));
      expect(answers.filter(({ success }) => success)).toHaveLength(4);
      expect(adSet.spentCents).toBe(2);
      expect(campaign.spentCents).toBe(2);
    });
  });

  describe('a click', () => {
    it('counts once for each day it was given, and costs nothing', async () => {
      const { ad, adSet, campaign } = onTheAir();
      await give(ad.id);
      await see(ad.id);
      expect(await service.recordClick(ad.id, 'eva', 'FEED', NOON)).toEqual({
        success: true,
      });
      expect(await service.recordClick(ad.id, 'eva', 'FEED', NOON)).toEqual({
        success: false,
      });
      // The campaign may end between the view and the click.
      campaign.status = 'COMPLETED';
      await give(ad.id, 'other', NOON);
      db.users.push({ id: 'other', dateOfBirth: day('1990-01-01') });
      await service.recordClick(ad.id, 'other', 'FEED', NOON);
      expect(db.dayStats).toMatchObject([{ views: 1, clicks: 2 }]);
      expect(adSet.spentCents).toBe(0);
    });

    it.each([
      ['it was not given to', 'eva', false],
      ['too young for ads', 'young', true],
    ])('does nothing from a person %s', async (_, userId, isGiven) => {
      const { ad } = onTheAir();
      if (isGiven) await give(ad.id, userId);
      expect(await service.recordClick(ad.id, userId, 'FEED', NOON)).toEqual({
        success: false,
      });
      expect(db.dayStats).toEqual([]);
    });
  });

  it('does nothing with an ad that is not there', async () => {
    expect(await see('gone')).toEqual({ success: false });
    expect(await service.recordClick('gone', 'eva', 'FEED')).toEqual({
      success: false,
    });
  });

  it('is kept as given once for each person and day, and counts where it was seen', async () => {
    const { ad } = onTheAir({
      adSet: { placements: ['FEED', 'STORIES', 'FRAMES'] },
    });
    await service.keepGiven([], 'eva', 'FEED', NOON);
    await give(ad.id);
    // Given again between the stories, which were closed before it came.
    await service.keepGiven([ad.id], 'eva', 'STORIES', NOON);
    expect(db.impressions).toMatchObject([
      { adId: ad.id, userId: 'eva', placement: 'FEED', views: 0 },
    ]);
    await service.recordView(ad.id, 'eva', 'FRAMES', NOON);
    await service.recordView(ad.id, 'eva', 'FEED', NOON);
    expect(db.impressions).toMatchObject([{ placement: 'FRAMES', views: 2 }]);
    await service.recordClick(ad.id, 'eva', 'FEED', NOON);
    expect(db.dayStats).toMatchObject([
      { placement: 'FRAMES', views: 1, clicks: 0 },
      { placement: 'FEED', views: 0, clicks: 1 },
    ]);
  });

  it('counts where it was given when it was not bought for where it says it was seen', async () => {
    const { ad } = onTheAir({ adSet: { placements: ['FEED'] } });
    await give(ad.id);
    await service.recordView(ad.id, 'eva', 'STORIES', NOON);
    await service.recordClick(ad.id, 'eva', 'STORIES', NOON);
    expect(db.dayStats).toMatchObject([
      { placement: 'FEED', views: 1, clicks: 1 },
    ]);
  });

  it('keeps who saw one in draft or rejected, which may run again: nobody is counted twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOON });
    for (const status of ['DRAFT', 'REJECTED'] as const) {
      const { ad } = onTheAir({ campaign: { status } });
      await give(ad.id, 'eva', day('2026-02-01'));
    }
    await service.purgeOldImpressions();
    expect(db.impressions).toHaveLength(2);
  });

  it('erases who saw what once the campaign is over, and after 90 days at most', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOON });
    const running = onTheAir().ad.id;
    const over = onTheAir({ campaign: { status: 'COMPLETED' } }).ad.id;
    const seen = (adId: string, on: string) =>
      db.impressions.push({
        id: `${adId}-${on}`,
        adId,
        userId: 'eva',
        day: day(on),
        placement: 'FEED',
        views: 1,
        clicked: false,
      });
    for (const adId of [running, over]) {
      for (const on of ['2025-12-09', '2025-12-10', '2026-01-08', '2026-01-09'])
        seen(adId, on);
    }
    await service.purgeOldImpressions();
    expect(db.impressions.map(({ id }) => id)).toEqual([
      `${running}-2025-12-10`,
      `${running}-2026-01-08`,
      `${running}-2026-01-09`,
      `${over}-2026-01-09`,
    ]);
  });

  it('a page is shown, and the server goes on, when what is kept cannot be written', async () => {
    const down = async () => {
      throw new Error('down');
    };
    const broken = new AdDeliveryService(
      { adImpression: { createMany: down, deleteMany: down } } as never,
      {} as never,
    );
    const log = vi
      .spyOn((broken as never as { logger: { error(): void } }).logger, 'error')
      .mockImplementation(() => undefined);
    await broken.keepGiven(['a'], 'eva', 'FEED');
    await broken.purgeOldImpressions();
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe('the pace of an ad set', () => {
  const adSet = (change = {}) => ({
    budgetType: 'DAILY' as const,
    budgetCents: 2400,
    notChargedCents: 0,
    startsOn: day('2026-03-09'),
    endsOn: day('2026-03-12'),
    spentCents: 0,
    spendDay: null as Date | null,
    spentTodayCents: 0,
    ...change,
  });
  const spentToday = (cents: number, change = {}) =>
    adSet({
      spendDay: TODAY,
      spentTodayCents: cents,
      spentCents: cents,
      ...change,
    });

  it('lets the budget of a day out hour by hour', () => {
    const at = (hour: number) =>
      new Date(`2026-03-10T${String(hour).padStart(2, '0')}:10:00.000Z`);
    expect(isOnPace(spentToday(99), at(0), TODAY)).toBe(true);
    expect(isOnPace(spentToday(100), at(0), TODAY)).toBe(false);
    expect(isOnPace(spentToday(100), at(1), TODAY)).toBe(true);
    expect(isOnPace(spentToday(2399), at(23), TODAY)).toBe(true);
    expect(isOnPace(spentToday(2400), at(23), TODAY)).toBe(false);
    // One given while it was on pace still counts.
    expect(mayStillSpend(spentToday(100), TODAY)).toBe(true);
  });

  it('shares a budget for all the days among those left', () => {
    const total = (change = {}) =>
      adSet({ budgetType: 'TOTAL', budgetCents: 1000, ...change });
    // Nothing spent on the first day: three days left.
    expect(adBudgetOfDay(total(), TODAY)).toBe(334);
    // What the day spends does not make its own share smaller.
    const half = { spendDay: TODAY, spentTodayCents: 200, spentCents: 200 };
    expect(adBudgetOfDay(total(half), TODAY)).toBe(334);
    expect(adBudgetOfDay(total(), day('2026-03-12'))).toBe(1000);
  });

  it('starts each day at zero, and never goes past what was charged', () => {
    const yesterday = { spendDay: day('2026-03-09'), spentTodayCents: 2400 };
    expect(mayStillSpend(adSet(yesterday), TODAY)).toBe(true);
    // A larger budget that came late is charged only for the days left.
    expect(
      adBudgetOfDay(
        adSet({ notChargedCents: 1000, spentCents: 7000 }),
        day('2026-03-12'),
      ),
    ).toBe(1600);
  });

  it('charges a cent on the view that completes it', () => {
    expect([0, 1, 2, 3].map(adViewCostCents)).toEqual([0, 1, 0, 1]);
  });
});

describe('whose turn it is', () => {
  it('comes first the more often the more budget is left, and the same on the same page', () => {
    const ads = [
      { id: 'small', budgetLeft: 100 },
      { id: 'large', budgetLeft: 300 },
    ];
    const first = Array.from(
      { length: 2000 },
      (_, i) => inTurnByBudget(ads, `page-${i}`)[0].id,
    );
    const share = first.filter((id) => id === 'large').length / 2000;
    expect(share).toBeGreaterThan(0.7);
    expect(share).toBeLessThan(0.8);
    expect(inTurnByBudget(ads, 'page-7')).toEqual(
      inTurnByBudget([...ads].reverse(), 'page-7'),
    );
  });

  it('takes two lists by turns, each first as often, and one fills what the other lacks', () => {
    const starts = Array.from(
      { length: 1000 },
      (_, i) => byTurns(['a'], [1], `page-${i}`)[0],
    );
    const share = starts.filter((one) => one === 'a').length / 1000;
    expect(share).toBeGreaterThan(0.44);
    expect(share).toBeLessThan(0.56);
    const mixed = byTurns(['a', 'b', 'c'], [1], 'x');
    expect([...mixed].map(String).sort()).toEqual(['1', 'a', 'b', 'c']);
    expect(mixed.slice(2)).toEqual(['b', 'c']);
  });
});
