import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  let appeals: Array<Record<string, unknown>>;

  const appeal = {
    targetType: 'AD_REJECTION' as const,
    targetId: 'ad-1',
    reason: 'The ad follows every rule',
  };
  const stored = (change: object = {}) => {
    appeals.push({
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
      topics: [],
      placements: ['FEED'],
    });
    ad = {
      ...db.stamp(),
      id: 'ad-1',
      adSetId: 'set-1',
      name: 'Photo',
      postId: null,
      destinationUrl: null,
      payerName: null,
      political: false,
      politicalDeclaredAt: REJECTED_AT,
      ...NOT_REVIEWED,
      submittedAt: new Date(REJECTED_AT.getTime() - 60_000),
      reviewStatus: 'REJECTED',
      reviewedAt: REJECTED_AT,
      reviewedById: 'staff-1',
      rejectionRule: 'ALCOHOL',
      rejectionReason: 'It advertises beer',
    };
    db.ads.push(ad);

    appeals = [];
    otherReviewer = { id: 'staff-2' };
    const tables = {
      appeal: {
        findFirst: async ({ where }: any) =>
          appeals.find(
            (one) =>
              one.targetId === where.targetId &&
              (one.createdAt as Date) >= where.createdAt.gte,
          ) ?? null,
        findUnique: async () => (appeals[0] ? { ...appeals[0] } : null),
        findMany: async () => appeals,
        count: async () => appeals.length,
        create: async ({ data }: any) => {
          appeals.push({ id: 'appeal-1', createdAt: new Date(), ...data });
          return appeals[0];
        },
        update: async ({ data }: any) => Object.assign(appeals[0], data),
      },
      user: { findUnique: async () => null },
      adminIdentity: { findFirst: vi.fn(async () => otherReviewer) },
    };
    const base = db.prisma();
    const prisma = {
      ...base,
      ...tables,
      $transaction: (work: (tx: unknown) => Promise<unknown>) =>
        base.$transaction((tx) =>
          work({
            ...(tx as object),
            ...tables,
            // The lock on the person is not of these tables.
            $queryRaw: async () => [{ id: 'locked' }],
          }),
        ),
    };
    notify = vi.fn().mockResolvedValue(undefined);
    service = new AppealsService(
      prisma as never,
      { create: notify } as never,
      {} as never,
      { emit: vi.fn() } as never,
      { invalidateProfileCache: vi.fn() } as never,
      {} as never,
      {} as never,
    );
  });

  it('is taken from its advertiser, once for each rejection', async () => {
    await service.create('ana', appeal);
    expect(appeals).toMatchObject([{ userId: 'ana', targetId: 'ad-1' }]);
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
    expect(appeals).toEqual([]);
  });

  it.each(['APPROVED', 'REJECTED'] as const)(
    'is not decided (%s) by who rejected the ad while somebody else can',
    async (status) => {
      stored();
      await expect(
        service.update('appeal-1', { status }, 'staff-1'),
      ).rejects.toMatchObject({ errorCode: 'APPEAL_NEEDS_ANOTHER_REVIEWER' });
      expect(appeals[0].status).toBe('PENDING');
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

  it('lost, the ad stays rejected with its reason', async () => {
    stored();
    await service.update('appeal-1', { status: 'REJECTED' }, 'staff-2');
    expect(ad).toMatchObject({
      reviewStatus: 'REJECTED',
      rejectionReason: 'It advertises beer',
      reviewedById: 'staff-1',
    });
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
});
