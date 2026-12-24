import type { AdCampaignProblem } from '@circlesfera/shared';
import {
  AD_BUDGET_TYPES,
  AD_CAMPAIGN_STATUSES,
  AD_OBJECTIVES,
  AD_PLACEMENTS,
  adViewsForBudget,
} from '@circlesfera/shared';
import { $Enums } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type FakeAd,
  FakeAdCampaigns,
  type FakeAdSet,
  type FakeCampaign,
  type FakePost,
  type FakeProfile,
  NOT_REVIEWED,
} from '../common/testing/fake-ad-campaigns.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { type AdSetInput, AdSetsService } from './ad-sets.service.js';
import { type AdInput, AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';

const owner = { userId: 'ana', profileId: 'shop' };
const stranger = { userId: 'eva', profileId: 'rival' };
// The session of a team member: the Profile in use is the shop, the person
// is not its owner.
const member = { userId: 'leo', profileId: 'shop' };

const failsWith = (errorCode: string, status?: number) =>
  expect.objectContaining(
    status === undefined ? { errorCode } : { errorCode, status },
  );

describe('the Ads Manager', () => {
  let db: FakeAdCampaigns;
  let open: boolean;
  let access: AdsAccessService;
  let campaigns: AdCampaignsService;
  let adSets: AdSetsService;
  let ads: AdsService;

  const profile = (change: Partial<FakeProfile> = {}): FakeProfile => ({
    id: 'shop',
    userId: 'ana',
    accountType: 'BUSINESS',
    verificationLevel: 'BUSINESS',
    privacyLevel: 'PUBLIC',
    isAccountBanned: false,
    suspendedUntil: null,
    ...change,
  });
  const company = (profileId: string, change: object = {}) => ({
    id: `company-of-${profileId}`,
    profileId,
    status: 'APPROVED',
    legalName: 'Acme SL',
    country: 'ES',
    taxId: 'B12345674',
    registrationNumber: null,
    domain: 'acme.es',
    ...change,
  });
  const post = (change: Partial<FakePost> = {}): FakePost => ({
    id: 'post-1',
    profileId: 'shop',
    visibility: 'PUBLIC',
    scheduledStatus: 'PUBLISHED',
    moderationStatus: 'VISIBLE',
    moderationPassedAt: new Date('2026-02-01'),
    deletedAt: null,
    archivedAt: null,
    ...change,
  });

  // Rows written straight to the tables, whatever the rules say.
  const storedCampaign = (change: Partial<FakeCampaign> = {}) => {
    const row: FakeCampaign = {
      ...db.stamp(),
      profileId: 'shop',
      name: 'Spring',
      objective: 'REACH',
      status: 'DRAFT',
      disputedAt: null,
      ...change,
    };
    db.campaigns.push(row);
    return row;
  };
  const storedAdSet = (campaignId: string, change: Partial<FakeAdSet> = {}) => {
    const row: FakeAdSet = {
      ...db.stamp(),
      campaignId,
      name: 'Spain',
      budgetType: 'DAILY',
      budgetCents: 500,
      startsOn: new Date('2026-03-10'),
      endsOn: new Date('2026-03-19'),
      countries: [],
      languages: ['es'],
      topics: [],
      placements: ['FEED'],
      ...change,
    };
    db.adSets.push(row);
    return row;
  };
  const storedAd = (adSetId: string, change: Partial<FakeAd> = {}) => {
    const row: FakeAd = {
      ...db.stamp(),
      adSetId,
      name: 'Photo',
      postId: 'post-1',
      destinationUrl: null,
      payerName: null,
      political: false,
      politicalDeclaredAt: new Date('2026-03-01'),
      ...NOT_REVIEWED,
      ...change,
    };
    db.ads.push(row);
    return row;
  };

  const newAdSet = (change: Partial<AdSetInput> = {}): AdSetInput => ({
    name: 'Spain',
    budgetType: 'DAILY',
    budgetCents: 500,
    startsOn: '2026-03-10',
    endsOn: '2026-03-19',
    languages: ['es'],
    placements: ['FEED'],
    ...change,
  });
  const newAd = (change: Partial<AdInput> = {}): AdInput => ({
    name: 'Photo',
    postId: 'post-1',
    political: false,
    ...change,
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T12:00Z') });
    db = new FakeAdCampaigns();
    db.profiles.push(
      profile(),
      profile({ id: 'rival', userId: 'eva' }),
      profile({ id: 'other-of-ana' }),
    );
    db.companies.push(company('shop'), company('rival'));
    db.posts.push(post(), post({ id: 'post-of-rival', profileId: 'rival' }));
    open = true;
    const prisma = db.prisma() as never;
    access = new AdsAccessService(
      prisma,
      { decrypt: (text: string) => text } as never,
      {
        isEnabled: async (key: string) => key === 'ads_on_sale' && open,
      } as never,
    );
    campaigns = new AdCampaignsService(prisma, access);
    adSets = new AdSetsService(prisma, access);
    ads = new AdsService(prisma, access);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says the same as the database, value for value', () => {
    expect(Object.values($Enums.AdObjective)).toEqual([...AD_OBJECTIVES]);
    expect(Object.values($Enums.AdCampaignStatus)).toEqual([
      ...AD_CAMPAIGN_STATUSES,
    ]);
    expect(Object.values($Enums.AdBudgetType)).toEqual([...AD_BUDGET_TYPES]);
    expect(Object.values($Enums.AdPlacement)).toEqual([...AD_PLACEMENTS]);
  });

  it('sells a thousand views for five euros', () => {
    expect(adViewsForBudget(500)).toBe(1000);
  });

  describe('who may use it', () => {
    it('is the owner of a Business Profile that shows the verified company mark', async () => {
      expect(await access.access(owner)).toEqual({
        open: true,
        allowed: true,
        reason: null,
        withdrawal: null,
      });
      await expect(access.assertMayWrite(owner)).resolves.toBeUndefined();
    });

    it('is told why staff withdrew it, on any Profile of theirs', async () => {
      const at = new Date('2026-03-01T09:00:00Z');
      const why = { reason: 'FRAUD', explanation: 'Stolen cards' };
      db.withdrawals.push(
        { id: 'w0', userId: owner.userId, restoredAt: at, ...why },
        {
          id: 'w1',
          userId: owner.userId,
          profileId: 'another',
          restoredAt: null,
          createdAt: at,
          ...why,
        },
      );
      expect(await access.access(owner)).toEqual({
        open: true,
        allowed: false,
        reason: 'ACCESS_WITHDRAWN',
        withdrawal: { id: 'w1', withdrawnAt: at.toISOString(), ...why },
      });
      await expect(access.assertMayWrite(owner)).rejects.toMatchObject({
        errorCode: 'ADS_ACCESS_WITHDRAWN',
        status: 403,
      });
      // Refused for it, it is always said why: both are read at once.
      const models = db.prisma();
      const read = vi
        .fn(models.adAccessWithdrawal.findFirst)
        .mockResolvedValueOnce(db.withdrawals[1] as never)
        .mockResolvedValue(null as never);
      const once = new AdsAccessService(
        {
          ...models,
          adAccessWithdrawal: { ...models.adAccessWithdrawal, findFirst: read },
        } as never,
        {} as never,
        { isEnabled: async () => true } as never,
      );
      expect(await once.access(owner)).toMatchObject({
        reason: 'ACCESS_WITHDRAWN',
        withdrawal: { id: 'w1' },
      });
      db.withdrawals.pop();
      await expect(access.assertMayWrite(owner)).resolves.toBeUndefined();
    });

    it.each([
      ['NOT_OWNER', 'PROFILE_NOT_FOUND', 404, () => (db.profiles = [])],
      [
        'PROFILE_RESTRICTED',
        'ADS_PROFILE_RESTRICTED',
        403,
        () => (db.profiles = [profile({ isAccountBanned: true })]),
      ],
      [
        'PROFILE_RESTRICTED',
        'ADS_PROFILE_RESTRICTED',
        403,
        () =>
          (db.profiles = [
            profile({ suspendedUntil: new Date('2026-03-10T12:00:01Z') }),
          ]),
      ],
      [
        'BUSINESS_PROFILE_REQUIRED',
        'ADS_BUSINESS_PROFILE_REQUIRED',
        403,
        () => (db.profiles = [profile({ accountType: 'CREATOR' })]),
      ],
      [
        'COMPANY_NOT_VERIFIED',
        'ADS_COMPANY_NOT_VERIFIED',
        403,
        () => (db.companies = []),
      ],
      // The verification is kept without the plan, but the mark is not shown.
      [
        'COMPANY_NOT_VERIFIED',
        'ADS_COMPANY_NOT_VERIFIED',
        403,
        () => (db.profiles = [profile({ verificationLevel: 'BASIC' })]),
      ],
      // The mark is hidden while another company waits for staff.
      [
        'COMPANY_NOT_VERIFIED',
        'ADS_COMPANY_NOT_VERIFIED',
        403,
        () =>
          db.companies.push(
            company('shop', { status: 'PENDING', legalName: 'Other SL' }),
          ),
      ],
    ])(
      'is refused with %s (%s)',
      async (reason, errorCode, status, arrange) => {
        arrange();
        expect(await access.access(owner)).toEqual({
          open: true,
          allowed: false,
          reason,
          withdrawal: null,
        });
        await expect(access.assertMayWrite(owner)).rejects.toThrow(
          failsWith(errorCode, status),
        );
      },
    );

    it('a suspension that ended refuses nobody', async () => {
      db.profiles = [
        profile({ suspendedUntil: new Date('2026-03-10T11:59:59Z') }),
      ];
      expect((await access.access(owner)).allowed).toBe(true);
    });

    it('never a member of the team, not even to read', async () => {
      const campaign = storedCampaign();
      expect((await access.access(member)).reason).toBe('NOT_OWNER');
      expect((await campaigns.list(member)).data).toEqual([]);
      await expect(campaigns.get(member, campaign.id)).rejects.toThrow(
        failsWith('AD_CAMPAIGN_NOT_FOUND', 404),
      );
      await expect(campaigns.remove(member, campaign.id)).rejects.toThrow(
        failsWith('AD_CAMPAIGN_NOT_FOUND', 404),
      );
      expect(db.campaigns).toHaveLength(1);
    });

    it('a session without a Profile finds nothing', async () => {
      storedCampaign();
      const nobody = { userId: 'ana', profileId: undefined as never };
      expect((await access.access(nobody)).reason).toBe('NOT_OWNER');
      expect((await campaigns.list(nobody)).data).toEqual([]);
    });
  });

  // Each write, on a campaign with one ad set and one ad.
  const writes: Array<
    [string, (ids: { c: string; s: string; a: string }) => Promise<unknown>]
  > = [
    [
      'creating a campaign',
      () => campaigns.create(owner, { name: 'x', objective: 'REACH' }),
    ],
    [
      'changing a campaign',
      ({ c }) => campaigns.update(owner, c, { name: 'x' }),
    ],
    ['creating an ad set', ({ c }) => adSets.create(owner, c, newAdSet())],
    ['changing an ad set', ({ s }) => adSets.update(owner, s, { name: 'x' })],
    ['creating an ad', ({ s }) => ads.create(owner, s, newAd())],
    ['changing an ad', ({ a }) => ads.update(owner, a, { name: 'x' })],
  ];

  const oneOfEach = (change: Partial<FakeCampaign> = {}) => {
    const campaign = storedCampaign(change);
    const adSet = storedAdSet(campaign.id);
    const ad = storedAd(adSet.id);
    return { c: campaign.id, s: adSet.id, a: ad.id };
  };

  describe.each(writes)('%s', (_name, write) => {
    it('is refused while the Ads Manager is closed', async () => {
      const ids = oneOfEach();
      const before = structuredClone([db.campaigns, db.adSets, db.ads]);
      open = false;
      await expect(write(ids)).rejects.toThrow(failsWith('ADS_NOT_OPEN', 403));
      expect([db.campaigns, db.adSets, db.ads]).toEqual(before);
    });

    it('is refused without the verified company mark', async () => {
      const ids = oneOfEach();
      db.companies = [];
      await expect(write(ids)).rejects.toThrow(
        failsWith('ADS_COMPANY_NOT_VERIFIED', 403),
      );
    });

    it('is done otherwise', async () => {
      await expect(write(oneOfEach())).resolves.toMatchObject({
        id: expect.any(String),
      });
    });
  });

  it('reading and deleting one’s own drafts ask only that they are one’s own', async () => {
    const ids = oneOfEach();
    open = false;
    db.companies = [];
    db.profiles[0].accountType = 'PERSONAL';
    expect((await campaigns.list(owner)).data).toHaveLength(1);
    expect((await campaigns.get(owner, ids.c)).id).toBe(ids.c);
    await ads.remove(owner, ids.a);
    expect(db.ads).toEqual([]);
    await adSets.remove(owner, ids.s);
    expect(db.adSets).toEqual([]);
    await campaigns.remove(owner, ids.c);
    expect(db.campaigns).toEqual([]);
  });

  describe('what is somebody else’s', () => {
    // By id, on what another Profile wrote and on what never existed.
    const uses: Array<
      [
        string,
        string,
        (
          who: typeof owner,
          ids: { c: string; s: string; a: string },
        ) => Promise<unknown>,
      ]
    > = [
      [
        'reading a campaign',
        'AD_CAMPAIGN_NOT_FOUND',
        (w, { c }) => campaigns.get(w, c),
      ],
      [
        'changing a campaign',
        'AD_CAMPAIGN_NOT_FOUND',
        (w, { c }) => campaigns.update(w, c, { name: 'x' }),
      ],
      [
        'deleting a campaign',
        'AD_CAMPAIGN_NOT_FOUND',
        (w, { c }) => campaigns.remove(w, c),
      ],
      [
        'creating an ad set',
        'AD_CAMPAIGN_NOT_FOUND',
        (w, { c }) => adSets.create(w, c, newAdSet()),
      ],
      [
        'changing an ad set',
        'AD_SET_NOT_FOUND',
        (w, { s }) => adSets.update(w, s, { name: 'x' }),
      ],
      [
        'deleting an ad set',
        'AD_SET_NOT_FOUND',
        (w, { s }) => adSets.remove(w, s),
      ],
      [
        'creating an ad',
        'AD_SET_NOT_FOUND',
        (w, { s }) => ads.create(w, s, newAd({ postId: 'post-of-rival' })),
      ],
      [
        'changing an ad',
        'AD_NOT_FOUND',
        (w, { a }) => ads.update(w, a, { name: 'x' }),
      ],
      ['deleting an ad', 'AD_NOT_FOUND', (w, { a }) => ads.remove(w, a)],
    ];

    it.each(uses)(
      '%s answers the same as an id that does not exist (%s)',
      async (_name, errorCode, use) => {
        const ids = oneOfEach();
        const before = structuredClone([db.campaigns, db.adSets, db.ads]);
        const notFound = failsWith(errorCode, 404);

        await expect(use(stranger, ids)).rejects.toThrow(notFound);
        await expect(
          use(stranger, { c: 'none', s: 'none', a: 'none' }),
        ).rejects.toThrow(notFound);
        expect([db.campaigns, db.adSets, db.ads]).toEqual(before);
      },
    );

    it('nor is it reached from another Profile of the same person', async () => {
      const ids = oneOfEach();
      const elsewhere = { userId: 'ana', profileId: 'other-of-ana' };
      await expect(campaigns.get(elsewhere, ids.c)).rejects.toThrow(
        failsWith('AD_CAMPAIGN_NOT_FOUND', 404),
      );
      await expect(ads.remove(elsewhere, ids.a)).rejects.toThrow(
        failsWith('AD_NOT_FOUND', 404),
      );
      expect((await campaigns.list(elsewhere)).data).toEqual([]);
    });
  });

  it.each(['COMPLETED', 'REJECTED', 'CANCELLED'])(
    'a campaign in %s is read, never changed or deleted',
    async (status) => {
      const ids = oneOfEach({ status });
      const before = structuredClone([db.campaigns, db.adSets, db.ads]);
      const locked = failsWith('AD_CAMPAIGN_NOT_DRAFT', 409);

      expect((await campaigns.get(owner, ids.c)).status).toBe(status);
      for (const [name, write] of writes.slice(1)) {
        await expect(write(ids), name).rejects.toThrow(locked);
      }
      await expect(campaigns.remove(owner, ids.c)).rejects.toThrow(locked);
      await expect(adSets.remove(owner, ids.s)).rejects.toThrow(locked);
      await expect(ads.remove(owner, ids.a)).rejects.toThrow(locked);
      expect([db.campaigns, db.adSets, db.ads]).toEqual(before);
    },
  );

  it.each(['IN_REVIEW', 'ACTIVE', 'PAUSED'])(
    'a campaign in %s keeps what was paid: only its ads and their audience change',
    async (status) => {
      const ids = oneOfEach({ status });
      const locked = failsWith('AD_CAMPAIGN_NOT_DRAFT', 409);
      const paid = failsWith('AD_CAMPAIGN_ALREADY_PAID', 409);
      const before = structuredClone([db.campaigns, db.adSets, db.ads]);

      for (const write of [
        () => campaigns.update(owner, ids.c, { name: 'x' }),
        () => campaigns.remove(owner, ids.c),
        () => adSets.create(owner, ids.c, newAdSet()),
        () => adSets.remove(owner, ids.s),
        () => ads.create(owner, ids.s, newAd()),
        () => ads.remove(owner, ids.a),
      ]) {
        await expect(write()).rejects.toThrow(locked);
      }
      for (const change of [
        { budgetCents: 400 },
        { budgetType: 'TOTAL' as const },
        { startsOn: '2026-03-11' },
        { endsOn: '2026-03-18' },
      ]) {
        await expect(adSets.update(owner, ids.s, change)).rejects.toThrow(paid);
      }
      expect([db.campaigns, db.adSets, db.ads]).toEqual(before);

      await ads.update(owner, ids.a, { name: 'y' });
      await adSets.update(owner, ids.s, { name: 'z' });
      expect([db.ads[0].name, db.adSets[0].name]).toEqual(['y', 'z']);
    },
  );

  describe('campaigns', () => {
    it('starts as a draft of the Profile in use, with what it lacks', async () => {
      const made = await campaigns.create(owner, {
        name: 'Spring',
        objective: 'LINK_CLICKS',
      });
      expect(made).toMatchObject({
        name: 'Spring',
        objective: 'LINK_CLICKS',
        status: 'DRAFT',
        costCents: 0,
        problems: ['NO_AD_SETS'],
        adSets: [],
      });
      expect(db.campaigns[0].profileId).toBe('shop');
    });

    it('lists the newest first, a page at a time, none twice or skipped', async () => {
      for (let i = 1; i <= 5; i++) storedCampaign({ name: `n${i}` });
      storedCampaign({ name: 'not mine', profileId: 'rival' });
      const names: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await campaigns.list(owner, cursor, 2);
        expect(page.data.length).toBeLessThanOrEqual(2);
        names.push(...page.data.map((one) => one.name));
        cursor = page.nextCursor;
      } while (cursor);
      expect(names).toEqual(['n5', 'n4', 'n3', 'n2', 'n1']);
    });

    it('says in the list what each costs, holds and lacks', async () => {
      const { s } = oneOfEach();
      storedAd(s, { political: true });
      expect((await campaigns.list(owner)).data).toEqual([
        expect.objectContaining({
          costCents: 5000,
          adSetCount: 1,
          adCount: 2,
          problems: ['POLITICAL_AD'],
        }),
      ]);
    });

    it('keeps 100 drafts at most, and counts nothing but drafts', async () => {
      for (let i = 0; i < 99; i++) storedCampaign();
      storedCampaign({ status: 'COMPLETED' });
      storedCampaign({ profileId: 'rival' });
      const input = { name: 'x', objective: 'REACH' as const };
      await campaigns.create(owner, input);
      await expect(campaigns.create(owner, input)).rejects.toMatchObject({
        errorCode: 'AD_CAMPAIGN_DRAFTS_FULL',
        details: { max: 100 },
      });
    });

    it('two created at the same moment never pass the limit', async () => {
      for (let i = 0; i < 99; i++) storedCampaign();
      const input = { name: 'x', objective: 'REACH' as const };
      const results = await Promise.allSettled([
        campaigns.create(owner, input),
        campaigns.create(owner, input),
        campaigns.create(owner, input),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(db.campaigns).toHaveLength(100);
    });

    it('refuses an objective without a destination while an ad has one', async () => {
      const ids = oneOfEach({ objective: 'LINK_CLICKS' });
      db.ads[0].destinationUrl = 'https://acme.es/';
      await expect(
        campaigns.update(owner, ids.c, { objective: 'REACH' }),
      ).rejects.toThrow(failsWith('AD_OBJECTIVE_HAS_DESTINATIONS', 409));
      expect(db.campaigns[0].objective).toBe('LINK_CLICKS');
      expect(db.ads[0].destinationUrl).toBe('https://acme.es/');

      await ads.update(owner, ids.a, { destinationUrl: null });
      const changed = await campaigns.update(owner, ids.c, {
        objective: 'REACH',
      });
      expect(changed.objective).toBe('REACH');
    });

    it('takes clicks on a link as the objective of a campaign with ads, which then lack a destination', async () => {
      const ids = oneOfEach();
      const changed = await campaigns.update(owner, ids.c, {
        objective: 'LINK_CLICKS',
      });
      expect(changed.problems).toEqual(['DESTINATION_MISSING']);
    });
  });

  describe('what a draft lacks', () => {
    const problems = async (id: string): Promise<AdCampaignProblem[]> =>
      (await campaigns.get(owner, id)).problems;

    it('is nothing when it is ready', async () => {
      expect(await problems(oneOfEach().c)).toEqual([]);
    });

    it('is an ad set, or the ads of one', async () => {
      const campaign = storedCampaign();
      expect(await problems(campaign.id)).toEqual(['NO_AD_SETS']);
      storedAd(storedAdSet(campaign.id).id);
      storedAdSet(campaign.id);
      expect(await problems(campaign.id)).toEqual(['AD_SET_WITHOUT_ADS']);
    });

    it('is a start day that has not passed: today still counts', async () => {
      const { c } = oneOfEach();
      vi.setSystemTime(new Date('2026-03-10T23:59:59Z'));
      expect(await problems(c)).toEqual([]);
      vi.setSystemTime(new Date('2026-03-11T00:00:00Z'));
      expect(await problems(c)).toEqual(['START_DAY_PASSED']);
    });

    it.each([
      ['erased', () => (db.ads[0].postId = null)],
      ['deleted', () => (db.posts[0].deletedAt = new Date())],
      ['archived', () => (db.posts[0].archivedAt = new Date())],
      ['removed', () => (db.posts[0].moderationStatus = 'REMOVED')],
      ['hidden by its author', () => (db.posts[0].visibility = 'PRIVATE')],
    ])(
      'is a post that may be advertised, when it was %s',
      async (_case, arrange) => {
        const { c } = oneOfEach();
        arrange();
        expect(await problems(c)).toEqual(['POST_NOT_AVAILABLE']);
      },
    );

    it('is topics ads may be aimed at, when one stored left the list', async () => {
      const { c, s } = oneOfEach();
      const adSet = db.adSets.find((one) => one.id === s) as FakeAdSet;
      adSet.topics = ['travel', 'fitness'];
      expect(await problems(c)).toEqual(['TOPIC_NOT_AVAILABLE']);
      adSet.topics = ['travel'];
      expect(await problems(c)).toEqual([]);
    });

    it('is an ad that is not political, and a destination for clicks on a link', async () => {
      const { c } = oneOfEach({ objective: 'LINK_CLICKS' });
      db.ads[0].political = true;
      expect(await problems(c)).toEqual([
        'POLITICAL_AD',
        'DESTINATION_MISSING',
      ]);
    });

    it('is a cost within the limit', async () => {
      const { c, s } = oneOfEach();
      const adSet = db.adSets.find((one) => one.id === s) as FakeAdSet;
      adSet.budgetType = 'TOTAL';
      adSet.budgetCents = 1_000_000;
      expect(await problems(c)).toEqual([]);
      adSet.budgetCents = 1_000_001;
      expect(await problems(c)).toEqual(['COST_OVER_LIMIT']);
    });

    it('is told of drafts only', async () => {
      const campaign = storedCampaign({ status: 'COMPLETED' });
      expect(await problems(campaign.id)).toEqual([]);
    });
  });

  describe('ad sets', () => {
    it('are stored as given, and what they cost is worked out here', async () => {
      const campaign = storedCampaign();
      const made = await adSets.create(
        owner,
        campaign.id,
        newAdSet({
          startsOn: '2026-03-30',
          endsOn: '2026-04-02',
          countries: ['ES', 'PT'],
          languages: ['es', 'en'],
          topics: ['travel'],
          placements: ['FEED', 'STORIES'],
        }),
      );
      expect(made).toMatchObject({
        budgetType: 'DAILY',
        budgetCents: 500,
        startsOn: '2026-03-30',
        endsOn: '2026-04-02',
        days: 4,
        costCents: 2000,
        countries: ['ES', 'PT'],
        languages: ['es', 'en'],
        topics: ['travel'],
        placements: ['FEED', 'STORIES'],
        ads: [],
      });
      await adSets.create(
        owner,
        campaign.id,
        newAdSet({ budgetType: 'TOTAL', budgetCents: 1500 }),
      );
      const read = await campaigns.get(owner, campaign.id);
      expect(read.costCents).toBe(3500);
      expect(read.adSets.map((one) => one.costCents)).toEqual([2000, 1500]);
      // Aimed at nothing in particular: everywhere, any topic.
      expect(read.adSets[1]).toMatchObject({ countries: [], topics: [] });
    });

    it('follow the rules of the days and the budget when created and when changed', async () => {
      const { c, s } = oneOfEach();
      const badDays = failsWith('AD_SET_DATES_INVALID', 400);
      const badBudget = failsWith('AD_SET_BUDGET_INVALID', 400);
      await expect(
        adSets.create(owner, c, newAdSet({ startsOn: '2026-03-09' })),
      ).rejects.toThrow(badDays);
      await expect(
        adSets.create(owner, c, newAdSet({ budgetCents: 99 })),
      ).rejects.toThrow(badBudget);
      await expect(
        adSets.update(owner, s, { endsOn: '2026-03-09' }),
      ).rejects.toThrow(badDays);
      await expect(
        adSets.update(owner, s, { budgetCents: 100_001 }),
      ).rejects.toThrow(badBudget);
      // The same cents for all of its ten days are too few.
      await expect(
        adSets.update(owner, s, { budgetType: 'TOTAL' }),
      ).rejects.toThrow(badBudget);
      expect(db.adSets).toHaveLength(1);
    });

    it('whose first day has passed can be renamed and end later, not start in the past again', async () => {
      const { s } = oneOfEach();
      vi.setSystemTime(new Date('2026-03-15T12:00:00Z'));
      expect((await adSets.update(owner, s, { name: 'New' })).name).toBe('New');
      // A form may send back the day it already has.
      const longer = await adSets.update(owner, s, {
        startsOn: '2026-03-10',
        endsOn: '2026-03-20',
      });
      expect(longer.days).toBe(11);
      await expect(
        adSets.update(owner, s, { startsOn: '2026-03-14' }),
      ).rejects.toThrow(failsWith('AD_SET_DATES_INVALID'));
    });

    it('cost up to 10,000 euros together, to the cent', async () => {
      const campaign = storedCampaign();
      const total = (budgetCents: number) =>
        newAdSet({ budgetType: 'TOTAL', budgetCents });
      const first = await adSets.create(owner, campaign.id, total(600_000));
      const over = {
        errorCode: 'AD_CAMPAIGN_COST_OVER_LIMIT',
        details: { maxCents: 1_000_000, maxEuros: 10_000 },
      };
      await expect(
        adSets.create(owner, campaign.id, total(400_001)),
      ).rejects.toMatchObject(over);
      await adSets.create(owner, campaign.id, total(400_000));
      await expect(
        adSets.update(owner, first.id, { budgetCents: 600_001 }),
      ).rejects.toMatchObject(over);
      // Its own cost is not counted twice.
      await adSets.update(owner, first.id, { budgetCents: 500_000 });
      await adSets.update(owner, first.id, { budgetCents: 600_000 });
      expect((await campaigns.get(owner, campaign.id)).costCents).toBe(
        1_000_000,
      );
    });

    it('can cost less even while the campaign is over the limit', async () => {
      const campaign = storedCampaign();
      const change = { budgetType: 'TOTAL' as const, budgetCents: 900_000 };
      const { id } = storedAdSet(campaign.id, change);
      storedAdSet(campaign.id, change);
      const lower = await adSets.update(owner, id, { budgetCents: 800_000 });
      expect(lower.costCents).toBe(800_000);
    });

    it('are 10 in a campaign at most, also when created at the same moment', async () => {
      const campaign = storedCampaign();
      for (let i = 0; i < 8; i++) storedAdSet(campaign.id);
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() => adSets.create(owner, campaign.id, newAdSet())),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      expect(db.adSets).toHaveLength(10);
      await expect(
        adSets.create(owner, campaign.id, newAdSet()),
      ).rejects.toMatchObject({
        errorCode: 'AD_SETS_FULL',
        details: { max: 10 },
      });
    });

    it('created at the same moment never cost more together than the campaign may', async () => {
      const campaign = storedCampaign();
      const half = newAdSet({ budgetType: 'TOTAL', budgetCents: 600_000 });
      await Promise.allSettled([
        adSets.create(owner, campaign.id, half),
        adSets.create(owner, campaign.id, half),
      ]);
      expect(db.adSets).toHaveLength(1);
    });
  });

  describe('ads', () => {
    it('show a post of the Profile and keep the political answer, with when it was given', async () => {
      const { s } = oneOfEach({ objective: 'LINK_CLICKS' });
      const made = await ads.create(
        owner,
        s,
        newAd({
          destinationUrl: 'https://ACME.es/spring',
          payerName: 'Acme Group',
          political: true,
        }),
      );
      expect(made).toMatchObject({
        postId: 'post-1',
        destinationUrl: 'https://acme.es/spring',
        payerName: 'Acme Group',
        political: true,
        politicalDeclaredAt: '2026-03-10T12:00:00.000Z',
      });
    });

    it('carry the picture of their post, the cover of its video, or nothing', async () => {
      const { c } = oneOfEach();
      const pictured = async (...media: object[]) => {
        Object.assign(db.posts[0], { media });
        return (await campaigns.get(owner, c)).adSets[0].ads[0].post;
      };
      const image = { type: 'image', url: 'https://m/1.jpg', media: null };
      expect(await pictured(image)).toEqual({
        type: 'POST',
        caption: null,
        thumbnailUrl: 'https://m/1.jpg',
      });
      const video = { type: 'video', url: 'https://m/1.mp4', media: null };
      expect((await pictured(video))?.thumbnailUrl).toBeNull();
      const covered = { ...video, thumbnailUrl: 'https://m/cover.jpg' };
      expect((await pictured(covered))?.thumbnailUrl).toBe(
        'https://m/cover.jpg',
      );
      expect((await pictured())?.thumbnailUrl).toBeNull();
      db.ads[0].postId = null;
      expect((await campaigns.get(owner, c)).adSets[0].ads[0].post).toBeNull();
    });

    it.each([
      ['removed by moderation', { moderationStatus: 'REMOVED' }],
      ['deleted by its author', { deletedAt: new Date() }],
      ['archived by its author', { archivedAt: new Date() }],
    ])('show nothing of a post %s, to its owner either', async (_, gone) => {
      const { c } = oneOfEach();
      Object.assign(db.posts[0], { caption: 'Seen' }, gone);
      const [ad] = (await campaigns.get(owner, c)).adSets[0].ads;
      expect(ad).toMatchObject({ postId: 'post-1', post: null });
    });

    it('choose among the posts that may be advertised, newest first, a page at a time', async () => {
      const [checked] = db.posts;
      db.posts = [
        checked,
        post({ id: 'theirs', profileId: 'rival' }),
        post({ id: 'other-profile', profileId: 'other-of-ana' }),
        post({ id: 'friends', visibility: 'FOLLOWERS' }),
        post({ id: 'scheduled', scheduledStatus: 'PENDING' }),
        post({ id: 'waiting', moderationPassedAt: null }),
        post({ id: 'flagged', moderationStatus: 'FLAGGED' }),
        post({ id: 'deleted', deletedAt: new Date() }),
        post({ id: 'archived', archivedAt: new Date() }),
      ];
      const image = { type: 'image', url: 'https://m/1.jpg', media: null };
      Object.assign(checked, { caption: 'Coats', media: [image] });
      expect((await ads.posts(owner)).data).toEqual([
        {
          id: 'post-1',
          type: 'POST',
          caption: 'Coats',
          thumbnailUrl: 'https://m/1.jpg',
        },
      ]);

      db.posts = Array.from({ length: 45 }, (_, i) =>
        Object.assign(post({ id: `p${i}` }), {
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
        }),
      );
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await ads.posts(owner, cursor);
        expect(page.data.length).toBeLessThanOrEqual(20);
        seen.push(...page.data.map(({ id }) => id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(Array.from({ length: 45 }, (_, i) => `p${44 - i}`));

      const [shop] = db.profiles.filter((one) => one.id === 'shop');
      shop.privacyLevel = 'PRIVATE';
      expect((await ads.posts(owner)).data).toEqual([]);
    });

    it('renew when it was given only as the political answer changes', async () => {
      const { a } = oneOfEach();
      await ads.update(owner, a, { name: 'New', political: false });
      expect(db.ads[0]).toMatchObject({
        name: 'New',
        politicalDeclaredAt: new Date('2026-03-01'),
      });
      await ads.update(owner, a, { political: true });
      expect(db.ads[0]).toMatchObject({
        political: true,
        politicalDeclaredAt: new Date('2026-03-10T12:00:00Z'),
      });
    });

    it.each([
      ['of another Profile', { profileId: 'rival' }],
      ['of another Profile of the person', { profileId: 'other-of-ana' }],
      ['not published yet', { scheduledStatus: 'SCHEDULED' }],
      ['not for everyone', { visibility: 'PRIVATE' }],
      ['flagged by moderation', { moderationStatus: 'FLAGGED' }],
      ['removed by moderation', { moderationStatus: 'REMOVED' }],
      ['deleted', { deletedAt: new Date() }],
      ['archived', { archivedAt: new Date() }],
      [
        'waiting for moderation and archived',
        { moderationPassedAt: null, archivedAt: new Date() },
      ],
    ])('never show a post %s', async (_case, change) => {
      const { s, a } = oneOfEach();
      db.posts.push(post({ id: 'post-2', ...change }));
      const notFound = failsWith('POST_NOT_FOUND', 404);
      await expect(
        ads.create(owner, s, newAd({ postId: 'post-2' })),
      ).rejects.toThrow(notFound);
      await expect(ads.update(owner, a, { postId: 'post-2' })).rejects.toThrow(
        notFound,
      );
    });

    it('never show a post while the Profile is private, and say so of those chosen before', async () => {
      const { s } = oneOfEach();
      const [shop] = db.profiles.filter((one) => one.id === 'shop');
      shop.privacyLevel = 'PRIVATE';
      await expect(ads.create(owner, s, newAd())).rejects.toThrow(
        failsWith('POST_NOT_FOUND', 404),
      );
      const [campaign] = (await campaigns.list(owner, undefined, 10)).data;
      expect(campaign.problems).toContain('POST_NOT_AVAILABLE');
    });

    it('wait for a post that moderation has not checked yet', async () => {
      const { s } = oneOfEach();
      db.posts.push(post({ id: 'post-2', moderationPassedAt: null }));
      await expect(
        ads.create(owner, s, newAd({ postId: 'post-2' })),
      ).rejects.toThrow(failsWith('CONTENT_UNDER_REVIEW', 400));
    });

    it('whose post is no longer available can be renamed', async () => {
      const { a } = oneOfEach();
      db.posts[0].deletedAt = new Date();
      const renamed = await ads.update(owner, a, {
        name: 'New',
        postId: 'post-1',
      });
      expect(renamed.name).toBe('New');
    });

    it('take a destination only for clicks on a link', async () => {
      const reach = oneOfEach();
      const notAllowed = failsWith('AD_DESTINATION_NOT_ALLOWED', 400);
      const destinationUrl = 'https://acme.es';
      await expect(
        ads.create(owner, reach.s, newAd({ destinationUrl })),
      ).rejects.toThrow(notAllowed);
      await expect(
        ads.update(owner, reach.a, { destinationUrl }),
      ).rejects.toThrow(notAllowed);

      const clicks = oneOfEach({ objective: 'LINK_CLICKS' });
      const invalid = failsWith('AD_DESTINATION_INVALID', 400);
      await expect(
        ads.update(owner, clicks.a, { destinationUrl: 'http://acme.es' }),
      ).rejects.toThrow(invalid);
      const changed = await ads.update(owner, clicks.a, { destinationUrl });
      expect(changed.destinationUrl).toBe('https://acme.es/');
      // What is not sent stays; a blank payer is none.
      const kept = await ads.update(owner, clicks.a, { payerName: '' });
      expect(kept).toMatchObject({
        destinationUrl: 'https://acme.es/',
        payerName: null,
      });
    });

    it('are 10 in an ad set at most, also when created at the same moment', async () => {
      const { s } = oneOfEach();
      for (let i = 0; i < 7; i++) storedAd(s);
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() => ads.create(owner, s, newAd())),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      expect(db.ads).toHaveLength(10);
      await expect(ads.create(owner, s, newAd())).rejects.toMatchObject({
        errorCode: 'ADS_FULL',
        details: { max: 10 },
      });
    });
  });
});
