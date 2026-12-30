import {
  AD_REJECTION_RULES,
  AD_REVIEW_STATUSES,
  type DecideAdInput,
  PROMOTION_REJECTION_RULES,
} from '@circlesfera/shared';
import { $Enums } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewPromotionDto } from '../admin/dto/review-promotion.dto.js';
import {
  askForReview,
  reviewAdsOfPost,
  settleAdReview,
} from '../common/ads/ad-review.js';
import {
  type FakeAd,
  FakeAdCampaigns,
  type FakePayment,
  NOT_GIVEN_BACK,
  NOT_REVIEWED,
} from '../common/testing/fake-ad-campaigns.js';
import {
  followAdPayment,
  recordAdPayment,
} from '../payments/ad-campaign-checkout.js';
import { AdReviewService } from './ad-review.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';
import { DecideAdDto } from './dto/ad-review.dto.js';

const owner = { userId: 'ana', profileId: 'shop' };
const failsWith = (errorCode: string, details?: object) =>
  expect.objectContaining({ errorCode, ...(details && { details }) });

const PAID_AT = new Date('2026-03-09T10:00Z');

describe('the review of ads', () => {
  let db: FakeAdCampaigns;
  let review: AdReviewService;
  let ads: AdsService;
  let adSets: AdSetsService;
  let emit: ReturnType<typeof vi.fn>;

  // A paid campaign with one ad set and as many ads as said.
  const paidCampaign = (
    howMany = 1,
    payment: Partial<FakePayment> = {},
    status = 'IN_REVIEW',
  ) => {
    const campaign = {
      ...db.stamp(),
      profileId: 'shop',
      name: 'Spring',
      objective: 'LINK_CLICKS' as const,
      status,
      disputedAt: null as Date | null,
    };
    const adSet = {
      ...db.stamp(),
      campaignId: campaign.id,
      name: 'Spain',
      budgetType: 'DAILY' as const,
      budgetCents: 500,
      startsOn: new Date('2026-03-10'),
      endsOn: new Date('2026-03-19'),
      countries: ['ES', 'PT'],
      languages: ['es' as const],
      topics: ['travel'],
      placements: ['FEED' as const],
    };
    db.campaigns.push(campaign);
    db.adSets.push(adSet);
    const made = Array.from({ length: howMany }, (_, i): FakeAd => {
      const ad = {
        ...db.stamp(),
        adSetId: adSet.id,
        name: `Photo ${i + 1}`,
        postId: 'post-1',
        destinationUrl: 'https://acme.example/',
        payerName: null,
        political: false,
        politicalDeclaredAt: PAID_AT,
        ...NOT_REVIEWED,
        submittedAt: new Date(PAID_AT.getTime() + i * 1000),
      };
      db.ads.push(ad);
      return ad;
    });
    const paid = {
      ...db.stamp(),
      campaignId: campaign.id,
      userId: 'ana',
      status: 'PAID',
      currency: 'EUR',
      budgetCents: 5000,
      vatCents: 1050,
      totalCents: 6050,
      termsVersion: 'v1',
      termsAcceptedAt: PAID_AT,
      billingCountry: 'ES',
      billingPostalCode: '28001',
      customerId: 'cus_1',
      checkoutSessionId: 'cs_1',
      paidAt: PAID_AT,
      ...NOT_GIVEN_BACK,
      ...payment,
    };
    db.payments.push(paid);
    db.transactions.push({
      ...db.stamp(),
      adPaymentId: paid.id,
      status: 'COMPLETED',
      takenBackCents: 0,
    });
    return { campaign, adSet, ads: made, payment: paid };
  };

  const approval = (ad: FakeAd, change: object = {}): DecideAdInput => ({
    decision: 'APPROVED',
    submittedAt: ad.submittedAt?.toISOString() ?? '',
    ...change,
  });
  const rejection = (ad: FakeAd, change: object = {}): DecideAdInput => ({
    decision: 'REJECTED',
    submittedAt: ad.submittedAt?.toISOString() ?? '',
    rule: 'MISLEADING',
    reason: 'It says free and it is not',
    ...change,
  });
  const later = (minutes = 1) =>
    vi.setSystemTime(Date.now() + minutes * 60_000);
  const inTransaction = <T>(work: (tx: never) => Promise<T>) =>
    db.prisma().$transaction((tx) => work(tx as never));
  const notices = () => emit.mock.calls.map(([, payload]) => payload.notice);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T12:00Z') });
    db = new FakeAdCampaigns();
    const profile = {
      accountType: 'BUSINESS',
      verificationLevel: 'BUSINESS',
      privacyLevel: 'PUBLIC',
      isAccountBanned: false,
      suspendedUntil: null,
    };
    db.profiles.push({ ...profile, id: 'shop', userId: 'ana' });
    db.companies.push({
      profileId: 'shop',
      status: 'APPROVED',
      legalName: 'Acme SL',
      country: 'ES',
      taxId: 'B12345674',
      registrationNumber: null,
      domain: 'acme.es',
    });
    const post = {
      profileId: 'shop',
      visibility: 'PUBLIC',
      scheduledStatus: 'PUBLISHED',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: new Date('2026-02-01'),
      deletedAt: null,
      archivedAt: null,
    };
    db.posts.push({ ...post, id: 'post-1' }, { ...post, id: 'post-2' });
    const prisma = db.prisma() as never;
    const access = new AdsAccessService(
      prisma,
      { decrypt: (text: string) => text } as never,
      { isEnabled: async () => true } as never,
    );
    emit = vi.fn();
    review = new AdReviewService(prisma, access, { emit } as never);
    ads = new AdsService(prisma, access);
    adSets = new AdSetsService(prisma, access);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the same states and rules as the database', () => {
    expect(Object.values($Enums.AdReviewStatus)).toEqual([
      ...AD_REVIEW_STATUSES,
    ]);
    expect(Object.values($Enums.AdRejectionRule)).toEqual([
      ...AD_REJECTION_RULES,
    ]);
  });

  it('takes any rule of the advertising terms, and no other', async () => {
    const refused = async (rule: string) => {
      const dto = plainToInstance(DecideAdDto, {
        decision: 'REJECTED',
        submittedAt: '2026-03-10T10:00:00.000Z',
        rule,
        reason: 'It sells something not advertised.',
      });
      return (await validate(dto)).map(({ property }) => property);
    };
    expect(await refused('MEDICINES')).toEqual([]);
    expect(await refused('UGLY')).toEqual(['rule']);
    expect(PROMOTION_REJECTION_RULES).toContain('MEDICINES');
    // The age of whoever pays is a reason for a promotion, never for the ad
    // of a verified company.
    expect(await refused('BUYER_UNDER_18')).toEqual(['rule']);
    const promotion = plainToInstance(ReviewPromotionDto, {
      status: 'REJECTED',
      rule: 'BUYER_UNDER_18',
      reason: 'The date of birth of the document says so.',
    });
    expect(await validate(promotion)).toEqual([]);
  });

  describe('the queue', () => {
    it('lists the ads of paid campaigns that wait, the oldest first, a page at a time', async () => {
      const { ads: made } = paidCampaign(3);
      made[0].submittedAt = new Date('2026-03-10T11:00Z');
      // Nobody reviews a draft, nor a campaign that is over.
      paidCampaign(1, {}, 'DRAFT');
      paidCampaign(1, {}, 'CANCELLED');

      const first = await review.list(undefined, 1, 2);
      const second = await review.list('PENDING', 2, 2);

      expect(first.meta).toMatchObject({ total: 3, totalPages: 2 });
      expect(first.data.map((ad) => ad.name)).toEqual(['Photo 2', 'Photo 3']);
      expect(second.data.map((ad) => ad.name)).toEqual(['Photo 1']);
    });

    it('says what staff need to decide: the audience, the company, the payment', async () => {
      paidCampaign();
      const [ad] = (await review.list()).data;
      expect(ad).toMatchObject({
        name: 'Photo 1',
        review: { status: 'PENDING', reviewedAt: null },
        submittedAt: PAID_AT.toISOString(),
        post: { id: 'post-1' },
        destinationUrl: 'https://acme.example/',
        political: false,
        adSet: {
          startsOn: '2026-03-10',
          endsOn: '2026-03-19',
          countries: ['ES', 'PT'],
          languages: ['es' as const],
          topics: ['travel'],
          placements: ['FEED'],
        },
        campaign: { name: 'Spring', status: 'IN_REVIEW' },
        advertiser: {
          profileId: 'shop',
          companyName: 'Acme SL',
          accessWithdrawn: false,
        },
        payments: [{ country: 'ES', postalCode: '28001', vatCents: 1050 }],
        addressToCheck: false,
        blockers: [],
      });
      // Nothing of the person who owns the Profile.
      expect(JSON.stringify(ad)).not.toContain('ana');
    });

    it('lists those decided, the last decided first', async () => {
      const { ads: made } = paidCampaign(2);
      await review.decide('staff-1', made[1].id, approval(made[1]));
      later();
      await review.decide('staff-1', made[0].id, approval(made[0]));
      const { data } = await review.list('APPROVED');
      expect(data.map((ad) => ad.name)).toEqual(['Photo 1', 'Photo 2']);
    });
  });

  describe('a decision', () => {
    it('approved, the ad and its campaign run, and it is written who approved', async () => {
      const { ads: made, campaign } = paidCampaign();
      const answer = await review.decide(
        'staff-1',
        made[0].id,
        approval(made[0]),
      );

      expect(answer).toMatchObject({
        review: { status: 'APPROVED', rejectionRule: null },
        campaign: { status: 'ACTIVE' },
      });
      expect(made[0]).toMatchObject({
        reviewStatus: 'APPROVED',
        reviewedById: 'staff-1',
      });
      expect(campaign.status).toBe('ACTIVE');
      expect(db.auditLogs).toMatchObject([
        { adminId: 'staff-1', action: 'AD_APPROVED', targetId: made[0].id },
      ]);
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'notification.create',
        expect.objectContaining({
          recipientId: 'shop',
          targetType: 'ad_campaign_approved',
          targetId: campaign.id,
          notice: { key: 'ad_campaign_approved', campaign: 'Spring' },
        }),
      );
    });

    it('rejected, its only ad rejects the campaign, and the advertiser reads the rule and the facts', async () => {
      const { ads: made, campaign } = paidCampaign();
      await review.decide('staff-1', made[0].id, rejection(made[0]));

      expect(made[0]).toMatchObject({
        reviewStatus: 'REJECTED',
        rejectionRule: 'MISLEADING',
        rejectionReason: 'It says free and it is not',
        reviewedById: 'staff-1',
      });
      expect(campaign.status).toBe('REJECTED');
      expect(db.auditLogs).toMatchObject([
        { action: 'AD_REJECTED', details: 'Rejected: MISLEADING' },
      ]);
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'notification.create',
        expect.objectContaining({
          targetType: 'ad_rejected',
          targetId: made[0].id,
          notice: {
            key: 'ad_rejected',
            ad: 'Photo 1',
            rule: 'MISLEADING',
            reason: 'It says free and it is not',
            campaignRejected: true,
          },
        }),
      );
    });

    it('with several ads, the campaign runs with one approved, and is told so once none waits', async () => {
      const { ads: made, campaign } = paidCampaign(3);
      await review.decide('staff-1', made[0].id, rejection(made[0]));
      expect(campaign.status).toBe('IN_REVIEW');
      await review.decide('staff-1', made[1].id, approval(made[1]));
      expect(campaign.status).toBe('ACTIVE');
      expect(notices().map(({ key }) => key)).toEqual(['ad_rejected']);

      await review.decide('staff-1', made[2].id, rejection(made[2]));
      expect(campaign.status).toBe('ACTIVE');
      expect(notices()).toEqual([
        expect.objectContaining({ key: 'ad_rejected' }),
        expect.objectContaining({
          key: 'ad_rejected',
          campaignRejected: false,
        }),
        { key: 'ad_campaign_approved', campaign: 'Spring' },
      ]);
    });

    it('takes an approved ad down later, without telling that the campaign was approved', async () => {
      const { ads: made, campaign } = paidCampaign(2);
      for (const ad of made)
        await review.decide('staff-1', ad.id, approval(ad));
      emit.mockClear();
      await review.decide('staff-2', made[0].id, rejection(made[0]));
      expect(campaign.status).toBe('ACTIVE');
      expect(notices().map(({ key }) => key)).toEqual(['ad_rejected']);
    });

    it.each([1, 2])(
      'rejected while the bank disputes the payment, the last of %i says nothing of an approval',
      async (howMany) => {
        const { ads: made, campaign } = paidCampaign(howMany, {}, 'ACTIVE');
        campaign.disputedAt = new Date();
        if (howMany === 2) made[1].reviewStatus = 'APPROVED';
        await review.decide('staff-1', made[0].id, rejection(made[0]));
        expect(notices().map(({ key }) => key)).toEqual(['ad_rejected']);
      },
    );

    it('is refused when the ad changed since it was looked at', async () => {
      const { ads: made } = paidCampaign();
      const looked = [approval(made[0]), rejection(made[0])];
      later();
      await ads.update(owner, made[0].id, {
        destinationUrl: 'https://other.example/',
      });
      for (const decision of looked) {
        await expect(
          review.decide('staff-1', made[0].id, decision),
        ).rejects.toEqual(failsWith('AD_CHANGED_SINCE_REVIEW'));
      }
      expect(made[0].reviewStatus).toBe('PENDING');
      expect(emit).not.toHaveBeenCalled();
    });

    it('is taken once: a rejected ad is approved only by its appeal', async () => {
      const { ads: made } = paidCampaign(2);
      await review.decide('staff-1', made[0].id, approval(made[0]));
      await review.decide('staff-1', made[1].id, rejection(made[1]));
      const closed = failsWith('AD_REVIEW_CLOSED');
      await expect(
        review.decide('staff-1', made[0].id, approval(made[0])),
      ).rejects.toEqual(closed);
      for (const again of [approval(made[1]), rejection(made[1])]) {
        await expect(
          review.decide('staff-1', made[1].id, again),
        ).rejects.toEqual(closed);
      }
    });

    it('two at the same moment: one counts, the other is told it was decided', async () => {
      const { ads: made } = paidCampaign();
      const results = await Promise.allSettled([
        review.decide('staff-1', made[0].id, rejection(made[0])),
        review.decide('staff-2', made[0].id, approval(made[0])),
      ]);
      expect(results.map((one) => one.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(db.auditLogs).toHaveLength(1);
    });

    it.each(['DRAFT', 'COMPLETED', 'REJECTED', 'CANCELLED'])(
      'is not taken of a campaign in %s',
      async (status) => {
        const { ads: made } = paidCampaign(1, {}, status);
        await expect(
          review.decide('staff-1', made[0].id, approval(made[0])),
        ).rejects.toEqual(failsWith('AD_REVIEW_CLOSED'));
      },
    );

    it('says when no ad has the id', async () => {
      await expect(
        review.decide('staff-1', 'none', {
          decision: 'APPROVED',
          submittedAt: PAID_AT.toISOString(),
        }),
      ).rejects.toEqual(failsWith('AD_NOT_FOUND'));
    });
  });

  describe('what cannot be approved', () => {
    const blocked: Array<[string, (ad: FakeAd) => void]> = [
      [
        'CAMPAIGN_DISPUTED',
        () => {
          db.campaigns[0].disputedAt = new Date();
        },
      ],
      [
        'ADVERTISER_NOT_ALLOWED',
        () => {
          db.profiles[0].isAccountBanned = true;
        },
      ],
      [
        'POST_NOT_AVAILABLE',
        () => {
          db.posts[0].moderationPassedAt = null;
        },
      ],
      [
        'POST_NOT_AVAILABLE',
        (ad) => {
          ad.postId = null;
        },
      ],
      [
        'POLITICAL_AD',
        (ad) => {
          ad.political = true;
        },
      ],
    ];
    it.each(blocked)(
      '%s: staff see it, and may only reject',
      async (blocker, spoil) => {
        const { ads: made } = paidCampaign();
        spoil(made[0]);
        expect((await review.list()).data[0].blockers).toEqual([blocker]);
        await expect(
          review.decide('staff-1', made[0].id, approval(made[0])),
        ).rejects.toEqual(
          failsWith('AD_NOT_APPROVABLE', { blockers: [blocker] }),
        );
        expect(made[0].reviewStatus).toBe('PENDING');
        await review.decide('staff-1', made[0].id, rejection(made[0]));
        expect(made[0].reviewStatus).toBe('REJECTED');
      },
    );

    it('asks to check the address of a Spanish company charged no VAT, and writes that it was', async () => {
      const { ads: made } = paidCampaign(1, {
        vatCents: 0,
        totalCents: 5000,
        billingPostalCode: '35001',
      });
      expect((await review.list()).data[0].addressToCheck).toBe(true);
      await expect(
        review.decide('staff-1', made[0].id, approval(made[0])),
      ).rejects.toEqual(failsWith('AD_ADDRESS_UNCHECKED'));
      await review.decide(
        'staff-1',
        made[0].id,
        approval(made[0], { addressChecked: true }),
      );
      expect(made[0].reviewStatus).toBe('APPROVED');
      expect(db.auditLogs[0].details).toContain('address checked');
    });

    it('asks for it too when a later payment, of a larger budget, did pay VAT', async () => {
      const { ads: made, payment } = paidCampaign(1, {
        vatCents: 0,
        totalCents: 5000,
        billingPostalCode: '35001',
      });
      db.payments.push({
        ...payment,
        ...db.stamp(),
        vatCents: 210,
        totalCents: 1210,
        billingPostalCode: '28001',
      });
      const [item] = (await review.list()).data;
      expect(item).toMatchObject({
        addressToCheck: true,
        payments: [{ postalCode: '35001', vatCents: 0 }],
      });
      // Another address with no VAT is shown beside it, each one once.
      for (const billingPostalCode of ['51001', '35001']) {
        db.payments.push({
          ...payment,
          ...db.stamp(),
          billingPostalCode,
        });
      }
      const postalCodes = async () =>
        (await review.list()).data[0].payments.map((one) => one.postalCode);
      expect(await postalCodes()).toEqual(['35001', '51001']);
      db.payments.splice(2);
      await expect(
        review.decide('staff-1', made[0].id, approval(made[0])),
      ).rejects.toEqual(failsWith('AD_ADDRESS_UNCHECKED'));

      // One given back no longer counts.
      payment.refundBudgetCents = 5000;
      expect((await review.list()).data[0]).toMatchObject({
        addressToCheck: false,
        payments: [{ postalCode: '28001' }],
      });
    });

    it('asks for nothing of a company abroad, which pays none', async () => {
      const { ads: made } = paidCampaign(1, {
        vatCents: 0,
        billingCountry: 'PT',
      });
      await review.decide('staff-1', made[0].id, approval(made[0]));
      expect(made[0].reviewStatus).toBe('APPROVED');
    });
  });

  describe('a change after the approval', () => {
    const approved = async (howMany = 1) => {
      const made = paidCampaign(howMany);
      for (const ad of made.ads) {
        await review.decide('staff-1', ad.id, approval(ad));
      }
      later();
      return made;
    };

    it.each([
      ['its post', { postId: 'post-2' }],
      ['its destination', { destinationUrl: 'https://other.example/' }],
      ['who pays', { payerName: 'Other SL' }],
      ['its political answer', { political: true }],
    ])(
      'of %s stops the ad until it is reviewed again',
      async (_what, change) => {
        const { ads: made, campaign } = await approved();
        const answer = await ads.update(owner, made[0].id, change);
        expect(answer.review).toEqual({
          status: 'PENDING',
          reviewedAt: null,
          rejectionRule: null,
          rejectionReason: null,
        });
        expect(made[0]).toMatchObject({
          submittedAt: new Date(),
          reviewedById: null,
        });
        expect(campaign.status).toBe('IN_REVIEW');
      },
    );

    it('of its name, or of nothing, changes no decision', async () => {
      const { ads: made, campaign } = await approved();
      await ads.update(owner, made[0].id, {
        name: 'New name',
        postId: 'post-1',
        destinationUrl: 'https://acme.example/',
        political: false,
      });
      expect(made[0].reviewStatus).toBe('APPROVED');
      expect(campaign.status).toBe('ACTIVE');
    });

    it.each([
      { countries: ['ES'] },
      { languages: ['es' as const, 'en' as const] },
      { topics: [] },
      { placements: ['FEED' as const, 'STORIES' as const] },
    ])('of the audience stops every ad of the set: %o', async (change) => {
      const { ads: made, adSet, campaign } = await approved(2);
      await adSets.update(owner, adSet.id, change);
      expect(made.map((ad) => ad.reviewStatus)).toEqual(['PENDING', 'PENDING']);
      expect(campaign.status).toBe('IN_REVIEW');
    });

    it('of the order of the countries, or of the name of the set, changes nothing', async () => {
      const { ads: made, adSet } = await approved();
      await adSets.update(owner, adSet.id, {
        name: 'Iberia',
        countries: ['PT', 'ES'],
      });
      expect(made[0].reviewStatus).toBe('APPROVED');
    });

    it('of no language to every language, which is the same, changes nothing', async () => {
      const { ads: made, adSet } = await approved();
      adSet.languages = [];
      await adSets.update(owner, adSet.id, { languages: ['es', 'en'] });
      expect(made[0].reviewStatus).toBe('APPROVED');
    });

    it('stops only the ad that changed; the campaign goes on with the others', async () => {
      const { ads: made, campaign } = await approved(2);
      await ads.update(owner, made[0].id, { postId: 'post-2' });
      expect(made.map((ad) => ad.reviewStatus)).toEqual([
        'PENDING',
        'APPROVED',
      ]);
      expect(campaign.status).toBe('ACTIVE');
    });

    it('sends a rejected ad back to review, corrected', async () => {
      const { ads: made } = paidCampaign(2);
      await review.decide('staff-1', made[0].id, rejection(made[0]));
      await ads.update(owner, made[0].id, { postId: 'post-2' });
      expect(made[0]).toMatchObject({
        reviewStatus: 'PENDING',
        rejectionRule: null,
        rejectionReason: null,
      });
    });

    it('withdraws the appeal still open of the rejection it corrects, and no other', async () => {
      const { ads: made } = paidCampaign(3);
      for (const ad of made.slice(0, 2)) {
        await review.decide('staff-1', ad.id, rejection(ad));
      }
      const appeal = { targetType: 'AD_REJECTION', resolvedAt: null };
      db.appeals.push(
        { ...appeal, id: 'open', targetId: made[0].id, status: 'PENDING' },
        { ...appeal, id: 'lost', targetId: made[0].id, status: 'REJECTED' },
        { ...appeal, id: 'other', targetId: made[1].id, status: 'PENDING' },
      );
      await ads.update(owner, made[0].id, { postId: 'post-2' });
      expect(db.appeals.map(({ status }) => status)).toEqual([
        'WITHDRAWN',
        'REJECTED',
        'PENDING',
      ]);
    });

    it('leaves a paused campaign paused', async () => {
      const { ads: made, campaign } = await approved();
      campaign.status = 'PAUSED';
      await ads.update(owner, made[0].id, { postId: 'post-2' });
      expect(campaign.status).toBe('PAUSED');
      emit.mockClear();
      await review.decide('staff-1', made[0].id, approval(made[0]));
      expect(campaign.status).toBe('PAUSED');
      expect(notices().map(({ key }) => key)).toEqual(['ad_campaign_approved']);
    });

    it('of what the post says stops every ad that shows it, in every campaign', async () => {
      const one = await approved(2);
      const other = await approved();
      one.ads[1].postId = 'post-2';
      await inTransaction((tx) => reviewAdsOfPost(tx, 'post-1'));
      expect(one.ads.map((ad) => ad.reviewStatus)).toEqual([
        'PENDING',
        'APPROVED',
      ]);
      expect(other.ads[0].reviewStatus).toBe('PENDING');
      expect([one.campaign.status, other.campaign.status]).toEqual([
        'ACTIVE',
        'IN_REVIEW',
      ]);
    });

    it('of a post whose campaign ends while it is waited for keeps its decision', async () => {
      const { ads: made, campaign } = await approved();
      await inTransaction((tx) => {
        const waiting = async () => {
          campaign.status = 'CANCELLED';
        };
        return reviewAdsOfPost(
          { ...(tx as object), $queryRaw: waiting } as never,
          'post-1',
        );
      });
      expect(made[0].reviewStatus).toBe('APPROVED');
    });

    it('of a post in a campaign that is over touches nothing', async () => {
      const { ads: made, campaign } = await approved();
      campaign.status = 'COMPLETED';
      await inTransaction((tx) => reviewAdsOfPost(tx, 'post-1'));
      expect(made[0].reviewStatus).toBe('APPROVED');
    });
  });

  describe('an appeal won', () => {
    const rejected = async (howMany = 1) => {
      const made = paidCampaign(howMany);
      for (const ad of made.ads) {
        await review.decide('staff-1', ad.id, rejection(ad));
      }
      later();
      const appealedAt = new Date();
      later();
      return { ...made, appealedAt };
    };
    const win = (ad: FakeAd, appealedAt: Date) =>
      inTransaction((tx) =>
        review.decideAppeal(tx, { adId: ad.id, appealedAt }, true, 'staff-2'),
      );

    it('approves the ad, and the campaign runs if its payment is still ours', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      await win(made[0], appealedAt);
      expect(made[0]).toMatchObject({
        reviewStatus: 'APPROVED',
        reviewedById: 'staff-2',
        rejectionRule: null,
        rejectionReason: null,
      });
      expect(campaign.status).toBe('ACTIVE');
    });

    it('worked out what is given back, the campaign is a draft though the refund is not made yet', async () => {
      const { ads: made, campaign, payment, appealedAt } = await rejected();
      Object.assign(payment, { refundBudgetCents: 5000 });
      expect(db.transactions[0].status).toBe('COMPLETED');
      expect(await win(made[0], appealedAt)).toBe('PAY_AGAIN');
      expect(campaign.status).toBe('DRAFT');
    });

    it('is a draft to pay whole again when only one of its payments is still ours', async () => {
      const {
        ads: made,
        campaign,
        adSet,
        payment,
        appealedAt,
      } = await rejected();
      Object.assign(adSet, { budgetCents: 800, notChargedCents: 1500 });
      const raise = {
        ...payment,
        ...db.stamp(),
        budgetCents: 1500,
        budgetRaises: [
          {
            adSetId: adSet.id,
            fromCents: 500,
            toCents: 800,
            notChargedCents: 1500,
          },
        ],
      };
      db.payments.push(raise);
      db.transactions.push({
        ...db.stamp(),
        adPaymentId: raise.id,
        status: 'COMPLETED',
        takenBackCents: 0,
      });
      payment.closedAt = new Date();
      expect(await win(made[0], appealedAt)).toBe('PAY_AGAIN');
      expect(campaign.status).toBe('DRAFT');
      expect(adSet).toMatchObject({ budgetCents: 800, notChargedCents: 0 });
      // Before anybody deletes the draft or pays it again.
      expect(raise.refundBudgetCents).toBe(1500);
    });

    it('runs when all of its payments are still ours, with the budgets they paid', async () => {
      const {
        ads: made,
        campaign,
        adSet,
        payment,
        appealedAt,
      } = await rejected();
      Object.assign(adSet, { budgetCents: 800, notChargedCents: 1500 });
      const raise = {
        ...payment,
        ...db.stamp(),
        budgetRaises: [
          {
            adSetId: adSet.id,
            fromCents: 500,
            toCents: 800,
            notChargedCents: 1500,
          },
        ],
      };
      db.payments.push(raise);
      db.transactions.push({
        ...db.stamp(),
        adPaymentId: raise.id,
        status: 'COMPLETED',
        takenBackCents: 0,
      });
      await win(made[0], appealedAt);
      expect(campaign.status).toBe('ACTIVE');
      expect(adSet).toMatchObject({ notChargedCents: 1500 });
    });

    it('taken back in part by the bank, its payment no longer pays for the campaign', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      db.transactions[0].takenBackCents = 1000;
      expect(await win(made[0], appealedAt)).toBe('PAY_AGAIN');
      expect(campaign.status).toBe('DRAFT');
    });

    it('given back, the campaign is a draft to pay again, and runs once paid with no new review', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      db.transactions[0].status = 'REFUNDED';
      expect(await win(made[0], appealedAt)).toBe('PAY_AGAIN');
      expect(campaign.status).toBe('DRAFT');
      expect(made[0].reviewStatus).toBe('APPROVED');

      db.payments.push({
        ...db.payments[0],
        id: 'payment-2',
        status: 'PENDING',
        paidAt: null,
      });
      await recordAdPayment(
        db.prisma() as never,
        {
          id: 'cs_2',
          metadata: { adPaymentId: 'payment-2' },
          payment_intent: 'pi_2',
          amount_total: 6050,
          total_details: { amount_tax: 1050 },
          currency: 'eur',
        } as never,
        0,
      );
      expect(campaign.status).toBe('ACTIVE');
    });

    it('of an ad whose post changed since is a new review, not an approval', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      await inTransaction((tx) => reviewAdsOfPost(tx, 'post-1'));
      // The rejection stays meanwhile: it is what is appealed.
      expect(made[0]).toMatchObject({
        reviewStatus: 'REJECTED',
        rejectionRule: 'MISLEADING',
      });
      expect(campaign.status).toBe('REJECTED');
      await win(made[0], appealedAt);
      expect(made[0].reviewStatus).toBe('PENDING');
      expect(campaign.status).toBe('IN_REVIEW');
    });

    it('during a dispute, its post changed after, is not shown once the dispute is won', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      campaign.disputedAt = new Date();
      await win(made[0], appealedAt);
      expect([made[0].reviewStatus, campaign.status]).toEqual([
        'APPROVED',
        'REJECTED',
      ]);
      later();
      await inTransaction((tx) => reviewAdsOfPost(tx, 'post-1'));
      expect(made[0]).toMatchObject({
        reviewStatus: 'PENDING',
        submittedAt: new Date(),
      });
      campaign.disputedAt = null;
      await inTransaction((tx) => settleAdReview(tx, campaign.id));
      expect(campaign.status).toBe('IN_REVIEW');
    });

    it('sees that its post changed though the clocks say that it was before', async () => {
      const { ads: made, appealedAt } = await rejected();
      vi.setSystemTime(made[0].reviewedAt!.getTime() - 5);
      await inTransaction((tx) => reviewAdsOfPost(tx, 'post-1'));
      vi.setSystemTime(appealedAt.getTime() + 60_000);
      expect(await win(made[0], appealedAt)).toBe('REVIEW');
      expect(made[0].reviewStatus).toBe('PENDING');
    });

    it('with its payment given back and its post changed, waits to be paid before it waits for review', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      db.transactions[0].status = 'REFUNDED';
      await inTransaction((tx) => reviewAdsOfPost(tx, 'post-1'));
      await win(made[0], appealedAt);
      expect(campaign.status).toBe('DRAFT');
      expect(made[0]).toMatchObject({
        reviewStatus: 'PENDING',
        submittedAt: null,
      });
    });

    it('does nothing to an ad already corrected, rejected again since, or gone', async () => {
      const { ads: made, appealedAt } = await rejected(2);
      made[0].reviewStatus = 'PENDING';
      made[1].reviewedAt = new Date();
      const before = structuredClone(db.ads);
      for (const ad of made) await win(ad, appealedAt);
      await win({ id: 'gone' } as FakeAd, appealedAt);
      expect(db.ads).toEqual(before);
    });

    it.each<[string, (made: Awaited<ReturnType<typeof rejected>>) => void]>([
      [
        'the address of its company was never checked',
        ({ payment }) => {
          payment.vatCents = 0;
        },
      ],
      [
        'its advertiser is banned',
        () => {
          db.profiles[0].isAccountBanned = true;
        },
      ],
      [
        'its post is not checked yet',
        () => {
          db.posts[0].moderationPassedAt = null;
        },
      ],
    ])('is reviewed anew, not shown, when %s', async (_what, spoil) => {
      const made = await rejected();
      spoil(made);
      await win(made.ads[0], made.appealedAt);
      expect(made.ads[0].reviewStatus).toBe('PENDING');
      expect(made.campaign.status).toBe('IN_REVIEW');
    });

    it('and reviewed anew, is not decided again by who rejected it while somebody else can', async () => {
      const { ads: made, payment, appealedAt } = await rejected(2);
      payment.vatCents = 0;
      for (const ad of made) {
        expect(await win(ad, appealedAt)).toBe('REVIEW');
      }
      // A change of the advertiser meanwhile gives it back to nobody.
      await ads.update(owner, made[0].id, { postId: 'post-2' });
      const decisions = [
        rejection(made[0]),
        approval(made[0], { addressChecked: true }),
      ];
      for (const decision of decisions) {
        await expect(
          review.decide('staff-1', made[0].id, decision),
        ).rejects.toEqual(failsWith('APPEAL_NEEDS_ANOTHER_REVIEWER'));
      }
      expect(db.staffAsked).toEqual(['content', 'content']);
      await review.decide('staff-2', made[0].id, decisions[0]);
      expect(made[0]).toMatchObject({
        reviewStatus: 'REJECTED',
        reviewedById: 'staff-2',
      });
    });

    it('approved at once, is not taken down by who rejected it, unless there is nobody else', async () => {
      const { ads: made, appealedAt } = await rejected();
      expect(await win(made[0], appealedAt)).toBeNull();
      await expect(
        review.decide('staff-1', made[0].id, rejection(made[0])),
      ).rejects.toEqual(failsWith('APPEAL_NEEDS_ANOTHER_REVIEWER'));
      db.staffAlone = true;
      await review.decide('staff-1', made[0].id, rejection(made[0]));
      expect(made[0].reviewStatus).toBe('REJECTED');
    });

    it('of a political ad is refused', async () => {
      const { ads: made, campaign, appealedAt } = await rejected();
      made[0].political = true;
      await expect(win(made[0], appealedAt)).rejects.toEqual(
        failsWith('AD_NOT_APPROVABLE', { blockers: ['POLITICAL_AD'] }),
      );
      expect(campaign.status).toBe('REJECTED');
    });

    it('while its payment is given back never leaves the campaign running', async () => {
      const { ads: made, campaign, payment, appealedAt } = await rejected();
      // The refund comes once the appeal approved the ad and before it reads
      // the ledger, which does not show the refund until that ends.
      let refund: Promise<unknown> | undefined;
      let reviewStatus = made[0].reviewStatus;
      Object.defineProperty(made[0], 'reviewStatus', {
        enumerable: true,
        get: () => reviewStatus,
        set: (next: string) => {
          reviewStatus = next;
          refund ??= inTransaction((tx) =>
            followAdPayment(tx, payment.id, 'refunded'),
          );
        },
      });
      await win(made[0], appealedAt);
      await refund;
      expect(reviewStatus).toBe('APPROVED');
      expect(campaign.status).toBe('CANCELLED');
    });

    it('while the bank disputes the payment the campaign waits; won, it runs', async () => {
      const { ads: made, campaign, payment, appealedAt } = await rejected();
      await inTransaction((tx) => followAdPayment(tx, payment.id, 'disputed'));
      await win(made[0], appealedAt);
      expect(made[0].reviewStatus).toBe('APPROVED');
      expect(campaign.status).toBe('REJECTED');
      await inTransaction((tx) => followAdPayment(tx, payment.id, 'won'));
      expect(campaign).toMatchObject({ status: 'ACTIVE', disputedAt: null });
    });
  });

  describe('a payment', () => {
    it('sends every ad of its draft to review', async () => {
      const { campaign, ads: made } = paidCampaign(2, { status: 'PENDING' });
      campaign.status = 'DRAFT';
      db.transactions = [];
      for (const ad of made) ad.submittedAt = null;
      await recordAdPayment(
        db.prisma() as never,
        {
          id: 'cs_1',
          metadata: { adPaymentId: db.payments[0].id },
          payment_intent: 'pi_1',
          amount_total: 6050,
          total_details: { amount_tax: 1050 },
          currency: 'eur',
        } as never,
        0,
      );
      expect(campaign.status).toBe('IN_REVIEW');
      expect(made.map((ad) => ad.submittedAt)).toEqual([
        new Date(),
        new Date(),
      ]);
      expect((await review.list()).data).toHaveLength(2);
    });

    it('of a campaign erased since changes nothing', async () => {
      const { payment } = paidCampaign();
      payment.campaignId = null;
      const before = structuredClone(db.campaigns);
      for (const what of ['disputed', 'won', 'lost', 'refunded'] as const) {
        await inTransaction((tx) => followAdPayment(tx, payment.id, what));
      }
      expect(db.campaigns).toEqual(before);
    });

    // A campaign given back, paid again and running.
    const paidAgain = () => {
      const made = paidCampaign();
      made.ads[0].reviewStatus = 'APPROVED';
      made.campaign.status = 'ACTIVE';
      db.transactions[0].status = 'REFUNDED';
      const second = {
        ...made.payment,
        ...db.stamp(),
        checkoutSessionId: 'cs_2',
      };
      db.payments.push(second);
      return { ...made, second };
    };

    it.each(['disputed', 'lost', 'refunded'] as const)(
      'given back before, and %s later, does nothing to the campaign paid again',
      async (what) => {
        const { campaign, payment } = paidAgain();
        await inTransaction((tx) => followAdPayment(tx, payment.id, what));
        expect(campaign).toMatchObject({ status: 'ACTIVE', disputedAt: null });
      },
    );

    it('won, one given back before does not lift the dispute of the last', async () => {
      const { campaign, payment, second } = paidAgain();
      await inTransaction((tx) => followAdPayment(tx, second.id, 'disputed'));
      await inTransaction((tx) => followAdPayment(tx, payment.id, 'won'));
      expect(campaign.disputedAt).not.toBeNull();
    });

    it('that brings an address to check sends the approved ads to review too', async () => {
      const { campaign, ads: made, payment } = paidCampaign();
      made[0].reviewStatus = 'APPROVED';
      // Disputed once, and given back: the new payment starts anew.
      Object.assign(campaign, { status: 'DRAFT', disputedAt: new Date() });
      Object.assign(payment, { status: 'PENDING', paidAt: null });
      db.transactions = [];
      await recordAdPayment(
        db.prisma() as never,
        {
          id: 'cs_1',
          metadata: { adPaymentId: payment.id },
          payment_intent: 'pi_1',
          amount_total: 5000,
          total_details: { amount_tax: 0 },
          currency: 'eur',
        } as never,
        0,
      );
      expect(made[0].reviewStatus).toBe('PENDING');
      expect(campaign).toMatchObject({ status: 'IN_REVIEW', disputedAt: null });
    });

    it('a change in a draft approved before asks for a new review once it is paid', async () => {
      const { campaign, ads: made } = paidCampaign();
      await review.decide('staff-1', made[0].id, approval(made[0]));
      campaign.status = 'DRAFT';
      const answer = await ads.update(owner, made[0].id, { postId: 'post-2' });
      expect(answer.review).toBeNull();
      expect(made[0].reviewStatus).toBe('PENDING');
      expect(campaign.status).toBe('DRAFT');
    });

    it('one that is gone is settled as nothing', async () => {
      await inTransaction(async (tx) => {
        expect(await settleAdReview(tx, 'none')).toBeNull();
        await askForReview(tx, { id: 'none' }, 'DRAFT');
      });
    });
  });
});
