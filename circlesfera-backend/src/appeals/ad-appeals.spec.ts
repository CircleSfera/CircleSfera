import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdAccessWithdrawalsService } from '../ad-campaigns/ad-access-withdrawals.service.js';
import { AdReviewService } from '../ad-campaigns/ad-review.service.js';
import { AdsAccessService } from '../ad-campaigns/ads-access.service.js';
import {
  type FakeAd,
  FakeAdCampaigns,
  NOT_REVIEWED,
} from '../common/testing/fake-ad-campaigns.js';
import { AppealsService } from './appeals.service.js';

const REJECTED_AT = new Date(Date.now() - 86_400_000);

// Appeals of rejected ads, over the tables of the Ads Manager.
describe('the appeal of a rejected ad', () => {
  let db: FakeAdCampaigns;
  let ad: FakeAd;
  let service: AppealsService;
  let notify: ReturnType<typeof vi.fn>;
  let otherReviewer: { id: string } | null;
  let emit: ReturnType<typeof vi.fn>;
  let email: ReturnType<typeof vi.fn>;

  const appeal = {
    targetType: 'AD_REJECTION' as const,
    targetId: 'ad-1',
    reason: 'The ad follows every rule',
  };
  const stored = (change: object = {}) => {
    db.appeals.push({
      ...appeal,
      id: 'appeal-1',
      userId: 'ana',
      status: 'PENDING',
      createdAt: new Date(REJECTED_AT.getTime() + 60_000),
      resolvedAt: null,
      ...change,
    });
  };

  beforeEach(() => {
    db = new FakeAdCampaigns();
    db.profiles.push(
      ...[
        ['shop', 'ana'],
        ['rival', 'eva'],
      ].map(([id, userId]) => ({
        id,
        userId,
        accountType: 'BUSINESS',
        verificationLevel: 'BUSINESS',
        privacyLevel: 'PUBLIC',
        isAccountBanned: false,
        suspendedUntil: null,
      })),
    );
    db.campaigns.push({
      ...db.stamp(),
      id: 'campaign-1',
      profileId: 'shop',
      name: 'Spring',
      objective: 'REACH',
      status: 'REJECTED',
      disputedAt: null,
    });
    db.adSets.push({
      ...db.stamp(),
      id: 'set-1',
      campaignId: 'campaign-1',
      name: 'Spain',
      budgetType: 'DAILY',
      budgetCents: 500,
      startsOn: new Date('2026-03-10'),
      endsOn: new Date('2026-03-19'),
      countries: [],
      languages: ['es' as const],
      topics: [],
      placements: ['FEED'],
    });
    ad = {
      ...db.stamp(),
      id: 'ad-1',
      adSetId: 'set-1',
      name: 'Photo',
      postId: 'post-1',
      destinationUrl: null,
      payerName: null,
      political: false,
      politicalDeclaredAt: REJECTED_AT,
      ...NOT_REVIEWED,
      submittedAt: new Date(REJECTED_AT.getTime() - 60_000),
      reviewStatus: 'REJECTED',
      reviewedAt: REJECTED_AT,
      decidedVersion: new Date(REJECTED_AT.getTime() - 60_000),
      reviewedById: 'staff-1',
      rejectionRule: 'ALCOHOL',
      rejectionReason: 'It advertises beer',
    };
    db.ads.push(ad);

    db.companies.push({
      profileId: 'shop',
      status: 'APPROVED',
      legalName: 'Acme SL',
      country: 'ES',
      taxId: 'B12345674',
      registrationNumber: null,
      domain: 'acme.es',
    });
    db.posts.push({
      id: 'post-1',
      profileId: 'shop',
      visibility: 'PUBLIC',
      scheduledStatus: 'PUBLISHED',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: REJECTED_AT,
      deletedAt: null,
      archivedAt: null,
    });
    otherReviewer = { id: 'staff-2' };
    const tables = {
      adminIdentity: { findFirst: vi.fn(async () => otherReviewer) },
    };
    const base = db.prisma();
    const prisma = { ...base, ...tables };
    notify = vi.fn().mockResolvedValue(undefined);
    emit = vi.fn();
    email = vi.fn().mockResolvedValue(undefined);
    db.users.push({ id: 'ana', email: 'ana@example.com', profiles: [{}] });
    service = new AppealsService(
      prisma as never,
      { create: notify } as never,
      { sendAppealDecisionEmail: email } as never,
      { emit } as never,
      { invalidateProfileCache: vi.fn() } as never,
      {} as never,
      {} as never,
      new AdReviewService(
        prisma as never,
        new AdsAccessService(
          prisma as never,
          { decrypt: (text: string) => text } as never,
          {} as never,
        ),
        {} as never,
      ),
      new AdAccessWithdrawalsService(prisma as never, {} as never),
    );
  });

  it('is taken from its advertiser, once for each rejection', async () => {
    await service.create('ana', appeal);
    expect(db.appeals).toMatchObject([{ userId: 'ana', targetId: 'ad-1' }]);
    await expect(service.create('ana', appeal)).rejects.toMatchObject({
      errorCode: 'APPEAL_ALREADY_MADE',
    });
  });

  it('is refused to anybody else, and of an ad that is not rejected', async () => {
    const notFound = { errorCode: 'AD_NOT_FOUND' };
    await expect(service.create('eva', appeal)).rejects.toMatchObject(notFound);
    ad.reviewStatus = 'PENDING';
    await expect(service.create('ana', appeal)).rejects.toMatchObject(notFound);
    await expect(
      service.create('ana', { ...appeal, targetId: undefined }),
    ).rejects.toThrow('targetId is required');
    expect(db.appeals).toEqual([]);
  });

  it.each(['APPROVED', 'REJECTED'] as const)(
    'is not decided (%s) by who rejected the ad while somebody else can',
    async (status) => {
      stored();
      await expect(
        service.update('appeal-1', { status }, 'staff-1'),
      ).rejects.toMatchObject({ errorCode: 'APPEAL_NEEDS_ANOTHER_REVIEWER' });
      expect(db.appeals[0].status).toBe('PENDING');
      expect(ad.reviewStatus).toBe('REJECTED');
    },
  );

  it('is decided by the same person when there is nobody else', async () => {
    stored();
    otherReviewer = null;
    await service.update('appeal-1', { status: 'APPROVED' }, 'staff-1');
    expect(ad.reviewStatus).toBe('APPROVED');
  });

  it('won, the ad is approved and the Profile that advertises is told', async () => {
    stored();
    await service.update('appeal-1', { status: 'APPROVED' }, 'staff-2');
    expect(ad).toMatchObject({
      reviewStatus: 'APPROVED',
      reviewedById: 'staff-2',
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ recipientId: 'shop' }),
    );
  });

  it('won with something left before it is shown, the advertiser is told so', async () => {
    stored();
    db.profiles[0].isAccountBanned = true;
    await service.update('appeal-1', { status: 'APPROVED' }, 'staff-2');
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        notice: expect.objectContaining({ adNext: 'PAY_AGAIN' }),
      }),
    );
    expect(email).toHaveBeenCalledWith(
      'ana@example.com',
      undefined,
      true,
      undefined,
      'PAY_AGAIN',
    );
    expect(ad).toMatchObject({
      reviewStatus: 'PENDING',
      overturnedReviewerId: 'staff-1',
    });
  });

  it('won when nothing can be shown, the advertiser is not told to wait nor to pay', async () => {
    const told = async () => {
      db.appeals = [];
      stored();
      Object.assign(ad, { reviewStatus: 'REJECTED', reviewedAt: REJECTED_AT });
      await service.update('appeal-1', { status: 'APPROVED' }, 'staff-2');
      return notify.mock.lastCall?.[0].notice.adNext;
    };
    db.withdrawals.push({ id: 'w', userId: 'ana', restoredAt: null });
    expect(await told()).toBe('NO_ACCESS');
    // Nor while the bank disputes its payment.
    Object.assign(db.campaigns[0], {
      status: 'REJECTED',
      disputedAt: new Date(),
    });
    expect(await told()).toBe('NO_ACCESS');
    db.campaigns[0].status = 'CANCELLED';
    expect(await told()).toBe('OVER');
  });

  it('lost, the ad stays rejected with its reason', async () => {
    stored();
    await service.update('appeal-1', { status: 'REJECTED' }, 'staff-2');
    expect(ad).toMatchObject({
      reviewStatus: 'REJECTED',
      rejectionReason: 'It advertises beer',
      reviewedById: 'staff-1',
    });
  });

  it('of an ad corrected meanwhile is withdrawn, and nobody is told it was won', async () => {
    stored();
    ad.reviewStatus = 'PENDING';
    const answer = await service.update(
      'appeal-1',
      { status: 'APPROVED' },
      'staff-2',
    );
    expect(answer).toMatchObject({ status: 'WITHDRAWN' });
    expect(db.appeals).toMatchObject([
      { status: 'WITHDRAWN', resolvedAt: expect.any(Date) },
    ]);
    expect(ad.reviewStatus).toBe('PENDING');
    expect(notify).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(db.auditLogs).toEqual([]);
  });

  it('decided by two at the same moment is decided once', async () => {
    stored();
    await Promise.all([
      service.update('appeal-1', { status: 'APPROVED' }, 'staff-2'),
      service.update('appeal-1', { status: 'REJECTED' }, 'staff-3'),
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect([db.appeals[0].status, ad.reviewStatus]).toEqual([
      'APPROVED',
      'APPROVED',
    ]);
  });

  it.each([
    ['APPROVED', 'REJECTED'],
    ['APPROVED', 'APPROVED'],
    ['APPROVED', 'PENDING'],
    ['REJECTED', 'REJECTED'],
    ['REJECTED', 'PENDING'],
    ['WITHDRAWN', 'APPROVED'],
    ['WITHDRAWN', 'REJECTED'],
    ['WITHDRAWN', 'PENDING'],
    ['PENDING', 'PENDING'],
  ] as const)('%s, it is not changed to %s', async (status, next) => {
    stored({ status });
    if (status === 'APPROVED') ad.reviewStatus = 'APPROVED';
    const before = structuredClone([db.appeals, db.ads]);
    await expect(
      service.update('appeal-1', { status: next }, 'staff-2'),
    ).rejects.toMatchObject({ errorCode: 'AD_REVIEW_CLOSED' });
    expect([db.appeals, db.ads]).toEqual(before);
    expect(notify).not.toHaveBeenCalled();
  });

  it('lost, it can still be granted', async () => {
    stored({ status: 'REJECTED', resolvedAt: new Date() });
    await service.update('appeal-1', { status: 'APPROVED' }, 'staff-2');
    expect([db.appeals[0].status, ad.reviewStatus]).toEqual([
      'APPROVED',
      'APPROVED',
    ]);
  });

  it('of a political ad cannot be won, and stays open', async () => {
    stored();
    ad.political = true;
    await expect(
      service.update('appeal-1', { status: 'APPROVED' }, 'staff-2'),
    ).rejects.toMatchObject({ errorCode: 'AD_NOT_APPROVABLE' });
    expect(db.appeals[0].status).toBe('PENDING');
    await service.update('appeal-1', { status: 'REJECTED' }, 'staff-2');
    expect(db.appeals[0].status).toBe('REJECTED');
  });

  it('shows staff what the advertiser was told', async () => {
    stored();
    expect((await service.findAll()).data[0].targetPreview).toEqual({
      text: null,
      moderationStatus: 'REJECTED',
      type: 'AD',
      adRejection: { rule: 'ALCOHOL', reason: 'It advertises beer' },
    });
    db.ads = [];
    expect((await service.findAll()).data[0].targetPreview).toBeNull();
  });

  describe('or of the access to advertising', () => {
    const ofAccess = {
      targetType: 'AD_ACCESS' as const,
      targetId: 'withdrawal-1',
      reason: 'Nothing we did breaks the terms',
    };
    let withdrawal: Record<string, unknown>;
    beforeEach(() => {
      withdrawal = {
        id: 'withdrawal-1',
        userId: 'ana',
        profileId: 'shop',
        reason: 'FRAUD',
        explanation: 'Three cards that were stolen',
        withdrawnById: 'staff-1',
        createdAt: REJECTED_AT,
        restoredAt: null,
      };
      db.withdrawals.push(withdrawal as never);
    });

    it('is taken from the person it is of, once, while it is in force', async () => {
      const gone = { errorCode: 'AD_ACCESS_NOT_WITHDRAWN' };
      await expect(service.create('eva', ofAccess)).rejects.toMatchObject(gone);
      // The person need not know its id.
      await service.create('ana', { ...ofAccess, targetId: undefined });
      expect(db.appeals[0].targetId).toBe('withdrawal-1');
      await expect(service.create('ana', ofAccess)).rejects.toMatchObject({
        errorCode: 'APPEAL_ALREADY_MADE',
      });
      withdrawal.restoredAt = new Date();
      await expect(service.create('ana', ofAccess)).rejects.toMatchObject(gone);
    });

    it('is not left open when the access is given back while it is written', async () => {
      let release = () => {};
      db.held.set(
        'withdrawal-1',
        new Promise((resolve) => {
          release = () => {
            db.held.delete('withdrawal-1');
            resolve();
          };
        }),
      );
      const written = service.create('ana', ofAccess);
      const refused = expect(written).rejects.toMatchObject({
        errorCode: 'AD_ACCESS_NOT_WITHDRAWN',
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      withdrawal.restoredAt = new Date();
      release();
      await refused;
      expect(db.appeals).toEqual([]);
    });

    it('is decided by somebody else, and won gives the access back', async () => {
      stored(ofAccess);
      await expect(
        service.update('appeal-1', { status: 'APPROVED' }, 'staff-1'),
      ).rejects.toMatchObject({ errorCode: 'APPEAL_NEEDS_ANOTHER_REVIEWER' });
      expect(withdrawal.restoredAt).toBeNull();
      await service.update('appeal-1', { status: 'APPROVED' }, 'staff-2');
      expect(withdrawal).toMatchObject({
        restoredAt: expect.any(Date),
        restoredById: 'staff-2',
      });
      expect(db.auditLogs).toMatchObject([
        { action: 'AD_ACCESS_RESTORED', targetId: 'withdrawal-1' },
        { action: 'REPORT_REVIEWED', targetType: 'appeal' },
      ]);
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'shop',
          notice: expect.objectContaining({
            key: 'appeal_decided',
            outcome: 'APPROVED',
          }),
        }),
      );
    });

    it('lost, it stays withdrawn', async () => {
      stored(ofAccess);
      await service.update('appeal-1', { status: 'REJECTED' }, 'staff-2');
      expect(db.appeals[0].status).toBe('REJECTED');
      expect(withdrawal.restoredAt).toBeNull();
    });

    it.each(['APPROVED', 'REJECTED'] as const)(
      'given back meanwhile, nothing is decided (%s)',
      async (status) => {
        stored(ofAccess);
        withdrawal.restoredAt = new Date();
        await service.update('appeal-1', { status }, 'staff-2');
        expect(db.appeals[0].status).toBe('WITHDRAWN');
        expect(notify).not.toHaveBeenCalled();
      },
    );

    it('shows staff what the person was told', async () => {
      stored(ofAccess);
      const preview = async () =>
        (await service.findAll()).data[0].targetPreview;
      expect(await preview()).toEqual({
        adWithdrawal: {
          reason: 'FRAUD',
          explanation: 'Three cards that were stolen',
        },
        moderationStatus: 'WITHDRAWN',
        type: 'AD_ACCESS',
      });
      withdrawal.restoredAt = new Date();
      expect(await preview()).toMatchObject({ moderationStatus: 'RESTORED' });
    });
  });
});
