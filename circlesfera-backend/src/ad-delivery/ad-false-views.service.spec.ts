import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type FakeAd,
  FakeAdCampaigns,
  type FakeAdSet,
  type FakeCampaign,
  type FakePayment,
  NOT_GIVEN_BACK,
  NOT_REVIEWED,
} from '../common/testing/fake-ad-campaigns.js';
import { AdFalseViewsService } from './ad-false-views.service.js';

vi.mock('@sentry/nestjs', () => ({ captureMessage: vi.fn() }));

const day = (text: string) => new Date(`${text}T00:00:00.000Z`);
const MONDAY = day('2026-03-09');
const TUESDAY = day('2026-03-10');

describe('AdFalseViewsService', () => {
  let db: FakeAdCampaigns;
  let service: AdFalseViewsService;
  let campaign: FakeCampaign & { peopleReached: number };
  let adSet: FakeAdSet;
  let ad: FakeAd & { peopleReached: number };

  const pay = (change: Partial<FakePayment> = {}): FakePayment => {
    const payment = {
      ...db.stamp(),
      campaignId: campaign.id,
      userId: 'owner',
      status: 'PAID',
      currency: 'EUR',
      budgetCents: 1000,
      vatCents: 210,
      totalCents: 1210,
      termsVersion: '1',
      termsAcceptedAt: MONDAY,
      billingCountry: 'ES',
      billingPostalCode: null,
      customerId: null,
      checkoutSessionId: null,
      ...NOT_GIVEN_BACK,
      paidAt: new Date('2026-03-09T10:00:00Z'),
      ...change,
    };
    db.payments.push(payment);
    db.transactions.push({
      id: `tx-${payment.id}`,
      type: 'AD_CAMPAIGN_PAYMENT',
      adPaymentId: payment.id,
      promotionId: null,
      amount: 1210,
      refundedCents: 0,
      takenBackCents: 0,
      currency: 'EUR',
      status: 'COMPLETED',
      stripePaymentIntentId: `pi-${payment.id}`,
    });
    return payment;
  };
  // So many different people, or programs, see the ad on a day.
  const seen = (count: number, automated: boolean, on = TUESDAY) => {
    for (let i = 0; i < count; i++) {
      const { id } = db.stamp();
      db.users.push({ id, botLabeledAt: automated ? new Date() : null });
      db.impressions.push({
        id: `seen-${id}`,
        adId: ad.id,
        userId: id,
        day: on,
        placement: 'FEED',
        views: 2,
        clicked: automated && i === 0,
      });
    }
  };
  const figures = (views: number, spentCents: number, on = TUESDAY) =>
    db.dayStats.push({
      ...db.stamp(),
      adId: ad.id,
      day: on,
      placement: 'FEED',
      views,
      clicks: 1,
      spentCents,
    });

  beforeEach(() => {
    vi.mocked(Sentry.captureMessage).mockClear();
    db = new FakeAdCampaigns();
    campaign = {
      ...db.stamp(),
      profileId: 'shop',
      name: 'Spring',
      objective: 'REACH',
      status: 'ACTIVE',
      disputedAt: null,
      spentCents: 5,
      peopleReached: 10,
    };
    db.campaigns.push(campaign);
    adSet = {
      ...db.stamp(),
      campaignId: campaign.id,
      name: 'Set',
      budgetType: 'TOTAL',
      budgetCents: 1000,
      viewCount: 10,
      spentCents: 5,
      startsOn: MONDAY,
      endsOn: day('2026-03-20'),
      countries: [],
      languages: ['es' as const],
      topics: [],
      placements: ['FEED'],
    };
    db.adSets.push(adSet);
    ad = {
      ...db.stamp(),
      adSetId: adSet.id,
      name: 'Ad',
      postId: 'post',
      destinationUrl: null,
      payerName: null,
      political: false,
      politicalDeclaredAt: MONDAY,
      ...NOT_REVIEWED,
      peopleReached: 10,
    };
    db.ads.push(ad);
    service = new AdFalseViewsService(db.prisma() as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('gives them back to the budget of a campaign that runs, and takes them off its figures', async () => {
    const payment = pay();
    seen(7, false);
    seen(3, true);
    figures(10, 5);
    const { updatedAt } = ad;

    await service.takeOff();
    await service.takeOff();

    // Seven real views are three cents.
    expect(adSet).toMatchObject({ viewCount: 7, spentCents: 3 });
    expect(campaign).toMatchObject({ spentCents: 3, peopleReached: 7 });
    expect(ad).toMatchObject({ peopleReached: 7, updatedAt });
    expect(db.dayStats[0]).toMatchObject({
      views: 7,
      clicks: 0,
      spentCents: 3,
    });
    expect(db.impressions).toHaveLength(7);
    expect(payment.refundBudgetCents).toBeNull();
  });

  it('leaves the views of people alone', async () => {
    pay();
    seen(10, false);
    await service.takeOff();
    expect(adSet).toMatchObject({ viewCount: 10, spentCents: 5 });
    expect(db.impressions).toHaveLength(10);
  });

  it('takes the cent charged with the view of another day from that day', async () => {
    pay();
    seen(1, true, MONDAY);
    Object.assign(adSet, { viewCount: 2, spentCents: 1 });
    figures(1, 0, MONDAY);
    figures(1, 1, TUESDAY);
    await service.takeOff();
    expect(db.dayStats).toMatchObject([
      { views: 0, spentCents: 0 },
      { views: 1, spentCents: 0 },
    ]);
  });

  it('takes a click off the place it was counted in', async () => {
    pay();
    seen(1, true);
    db.dayStats.push(
      ...['FEED', 'FRAMES'].map((placement) => ({
        ...db.stamp(),
        adId: ad.id,
        day: TUESDAY,
        placement,
        views: 5,
        clicks: placement === 'FEED' ? 0 : 1,
        spentCents: 2,
      })),
    );
    await service.takeOff();
    expect(db.dayStats).toMatchObject([
      { views: 4, clicks: 0 },
      { views: 5, clicks: 0 },
    ]);
  });

  describe('once the campaign is over', () => {
    beforeEach(() => {
      campaign.status = 'COMPLETED';
      seen(4, true);
    });

    it('adds them to a refund that is not made yet', async () => {
      const payment = pay({ refundBudgetCents: 995 });
      await service.takeOff();
      expect(payment).toMatchObject({
        refundBudgetCents: 997,
        closedAt: null,
        refundSkippedAt: null,
      });
    });

    it('waits while the app is making it', async () => {
      const payment = pay({
        refundBudgetCents: 995,
        refundClaimedAt: new Date(),
      });
      const error = vi.spyOn(Logger.prototype, 'error');
      await service.takeOff();
      expect(payment.refundBudgetCents).toBe(995);
      expect(error).not.toHaveBeenCalled();
      // The next run finds them: nothing was taken off yet.
      expect(db.impressions).toHaveLength(4);
      expect(adSet).toMatchObject({ viewCount: 10, spentCents: 5 });
    });

    it.each([
      ['staff settled in part', { refundWaivedCents: 100 }, false],
      ['the bank took back in part', {}, true],
    ])('leaves them to staff of a payment %s', async (_how, change, lost) => {
      const payment = pay({
        refundBudgetCents: 0,
        closedAt: new Date(),
        ...change,
      });
      if (lost) {
        db.disputes.push({
          id: 'dispute',
          stripePaymentIntentId: `pi-${payment.id}`,
          status: 'lost',
          amountCents: 500,
          currency: 'EUR',
        });
      }
      // Enough to owe more than what staff gave up.
      Object.assign(adSet, { viewCount: 400, spentCents: 200 });
      seen(396, true);
      await service.takeOff();
      expect(payment).toMatchObject({
        refundBudgetCents: 200,
        closedAt: null,
        refundSkippedAt: expect.any(Date),
        refundSkippedReason: 'views_not_real',
      });
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    });

    it('has the app give them back of one that was spent whole', async () => {
      const payment = pay({
        budgetCents: 5,
        totalCents: 6,
        refundBudgetCents: 0,
        closedAt: new Date(),
      });
      await service.takeOff();
      expect(payment).toMatchObject({
        refundBudgetCents: 2,
        closedAt: null,
        refundSkippedAt: null,
      });
      expect(Sentry.captureMessage).not.toHaveBeenCalled();
    });

    it('leaves them to staff, told once, when the rest was refunded', async () => {
      const payment = pay({
        refundBudgetCents: 995,
        refundedCents: 1204,
        creditNoteId: 'cn_1',
        refundId: 're_1',
        closedAt: new Date(),
      });
      Object.assign(db.transactions[0], { refundedCents: 1204 });
      await service.takeOff();
      await service.takeOff();
      expect(payment).toMatchObject({
        refundBudgetCents: 997,
        closedAt: null,
        refundedCents: null,
        refundSkippedAt: expect.any(Date),
        refundSkippedReason: 'views_not_real',
      });
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    });

    it('gives nothing back of a payment the bank took back whole', async () => {
      const payment = pay({ refundBudgetCents: 995, closedAt: new Date() });
      db.disputes.push({
        id: 'dispute',
        stripePaymentIntentId: `pi-${payment.id}`,
        status: 'lost',
        amountCents: 1210,
        currency: 'EUR',
      });
      await service.takeOff();
      expect(payment.closedAt).not.toBeNull();
      expect(Sentry.captureMessage).not.toHaveBeenCalled();
    });

    it('counts those seen before it was paid again with the payment of then', async () => {
      const first = pay({
        refundBudgetCents: 0,
        closedAt: new Date(),
        paidAt: new Date('2026-03-09T10:00:00Z'),
      });
      const again = pay({ paidAt: new Date('2026-03-15T10:00:00Z') });
      campaign.status = 'ACTIVE';
      // Half a cent is given back as a whole one.
      seen(1, true);
      await service.takeOff();
      expect(first).toMatchObject({ refundBudgetCents: 3, closedAt: null });
      expect(again.refundBudgetCents).toBeNull();
      // What it has spent since then is not touched; the people reached are
      // those of both payments.
      expect(campaign).toMatchObject({ spentCents: 5, peopleReached: 5 });
    });
  });

  it('goes on with the others when one fails', async () => {
    pay();
    seen(2, true);
    const prisma = db.prisma();
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    service = new AdFalseViewsService({
      ...prisma,
      $transaction: vi.fn().mockRejectedValue(new Error('db down')),
    } as never);
    await expect(service.takeOff()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
