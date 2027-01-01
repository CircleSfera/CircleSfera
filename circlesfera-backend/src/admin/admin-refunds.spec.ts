import { ErrorCode } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as Sentry from '@sentry/nestjs';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  ADMIN_STEP_UP_KEY,
  AdminGuard,
  STAFF_PERMISSIONS_KEY,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  FakeAdCampaigns,
  NOT_GIVEN_BACK,
} from '../common/testing/fake-ad-campaigns.js';
import {
  ADMIN_BEARER,
  createControllerApp,
} from '../common/testing/http-controller.js';
import { paymentEventServices } from '../payments/testing/payment-event-services.js';
import { AdminRefundsController } from './admin-refunds.controller.js';
import { AdminRefundsService } from './admin-refunds.service.js';

vi.mock('@sentry/nestjs', () => ({ captureMessage: vi.fn() }));

const PAID = 12100;
// What was not spent, its VAT included.
const OWED = 6050;
const NOTE = 'Transfer of 12 January';
const refused = (errorCode: ErrorCode) =>
  expect.objectContaining({ errorCode });

// Both kinds, as the database holds them, with the notices of the provider.
describe.each(['PROMOTION', 'AD_CAMPAIGN'] as const)(
  'a refund of a %s left to staff',
  (kind) => {
    const id = kind === 'PROMOTION' ? 'promo-1' : 'pay-1';
    const isPromotion = kind === 'PROMOTION';
    let db: FakeAdCampaigns;
    let service: AdminRefundsService;
    let events: ReturnType<typeof paymentEventServices>;
    // What the provider still counts as refunded of the payment.
    let standing: Record<string, number>;

    const payment = () => db.transactions[0];
    const transfers = () => db.transactions.slice(1);
    const row = () =>
      (isPromotion ? db.promotions[0] : db.payments[0]) as Record<
        string,
        unknown
      >;
    const list = async () => (await service.getRefunds()).data;
    const told = () => vi.mocked(Sentry.captureMessage).mock.calls.length;
    const total = () =>
      Object.values(standing).reduce((sum, cents) => sum + cents, 0);
    const read = async () => ({ refundedCents: total(), someFailed: true });

    const atProvider = async (refundId: string, cents: number) => {
      standing[refundId] = cents;
      await events.refunds.handleChargeRefunded(
        { payment_intent: 'pi_1', amount: PAID, amount_refunded: total() },
        read,
      );
    };
    const fails = async (
      refundId: string,
      metadata = {},
      failure_reason = 'declined',
    ) => {
      delete standing[refundId];
      await events.refunds.handleRefundFailed(
        { id: refundId, payment_intent: 'pi_1', metadata, failure_reason },
        read,
      );
    };
    const dispute = (status: string, amountCents: number, disputeId = 'dp_1') =>
      db.disputes.push({
        id: disputeId,
        stripeDisputeId: disputeId,
        stripePaymentIntentId: 'pi_1',
        transactionId: 'tx-1',
        status,
        amountCents,
        currency: 'EUR',
        settledAt: null,
      });
    const transfer = async (amountCents: number, owedCents?: number) =>
      service.settle('admin-1', kind, id, {
        way: 'BANK_TRANSFER',
        amountCents,
        owedCents: owedCents ?? (await list())[0].amountCents,
        note: NOTE,
      });
    const nothingOwed = async () =>
      service.settle('admin-1', kind, id, {
        way: 'NOTHING_OWED',
        owedCents: (await list())[0].amountCents,
        note: NOTE,
      });

    beforeEach(() => {
      vi.mocked(Sentry.captureMessage).mockReset();
      standing = {};
      db = new FakeAdCampaigns();
      const left = {
        currency: 'EUR',
        userId: 'ana',
        user: { id: 'ana', email: 'ana@example.com' },
        refundSkippedAt: new Date('2027-01-10T10:00:00Z'),
        refundSkippedReason: 'refund_failed',
      };
      if (isPromotion) {
        db.promotions.push({
          id,
          status: 'CANCELLED',
          budgetCents: OWED,
          refundWaivedCents: null,
          disputedAt: null,
          refundedAt: null,
          refundConfirmedAt: null,
          ...left,
        });
      } else {
        db.payments.push({
          id,
          campaignId: null,
          status: 'PAID',
          ...NOT_GIVEN_BACK,
          budgetCents: 10000,
          totalCents: PAID,
          refundBudgetCents: 5000,
          ...left,
        } as never);
      }
      db.transactions.push({
        id: 'tx-1',
        promotionId: isPromotion ? id : null,
        adPaymentId: isPromotion ? null : id,
        amount: PAID,
        vatCents: 2100,
        refundedCents: 0,
        currency: 'EUR',
        status: 'COMPLETED',
        stripePaymentIntentId: 'pi_1',
      });
      const prisma = db.prisma() as never;
      service = new AdminRefundsService(prisma);
      events = paymentEventServices(prisma);
    });

    it('is listed with what is owed, to whom and where to look at it', async () => {
      expect(await service.getRefunds()).toEqual({
        data: [
          {
            kind,
            id,
            amountCents: OWED,
            refundedCents: 0,
            transferredCents: 0,
            takenBackCents: 0,
            currency: 'EUR',
            reason: 'FAILED',
            canSettle: true,
            since: new Date('2027-01-10T10:00:00Z'),
            payer: { id: 'ana', email: 'ana@example.com' },
            stripePaymentIntentId: 'pi_1',
          },
        ],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      });
    });

    it('is settled by a transfer, with its line in the ledger and who made it', async () => {
      await transfer(OWED);

      expect(await list()).toEqual([]);
      expect(row()).toMatchObject(
        isPromotion
          ? {
              refundedAt: expect.any(Date),
              refundConfirmedAt: expect.any(Date),
            }
          : { closedAt: expect.any(Date), refundedCents: OWED },
      );
      expect(transfers()).toEqual([
        expect.objectContaining({
          type: isPromotion ? 'PROMOTION_PAYMENT' : 'AD_CAMPAIGN_PAYMENT',
          amount: -OWED,
          vatCents: -1050,
          currency: 'EUR',
          status: 'REFUNDED',
          senderId: 'ana',
          promotionId: isPromotion ? id : null,
          adPaymentId: isPromotion ? null : id,
        }),
      ]);
      const [log] = db.auditLogs;
      expect(log).toMatchObject({
        adminId: 'admin-1',
        action: 'REFUND_SETTLED',
        targetType: isPromotion ? 'PROMOTION' : 'AD_PAYMENT',
        targetId: id,
      });
      expect(JSON.parse(log.details as string)).toEqual({
        way: 'BANK_TRANSFER',
        amountCents: OWED,
        owedCents: OWED,
        currency: 'EUR',
        reason: 'refund_failed',
        note: NOTE,
      });
    });

    it('is written down once: two at the same moment, or a second press', async () => {
      const both = await Promise.allSettled([
        transfer(2000, OWED),
        transfer(2000, OWED),
      ]);
      expect(both.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(both.find(({ status }) => status === 'rejected')).toEqual({
        status: 'rejected',
        reason: refused(ErrorCode.REFUND_OWED_CHANGED),
      });
      expect(transfers()).toHaveLength(1);
      expect(db.auditLogs).toHaveLength(1);

      await transfer(OWED - 2000);
      await expect(transfer(OWED, OWED)).rejects.toEqual(
        refused(ErrorCode.REFUND_ALREADY_SETTLED),
      );
      expect(transfers()).toHaveLength(2);
    });

    it('stays with what is left after a smaller transfer', async () => {
      await transfer(2000);
      expect(await list()).toEqual([
        expect.objectContaining({
          amountCents: OWED - 2000,
          transferredCents: 2000,
          reason: 'REFUNDED_OUTSIDE',
        }),
      ]);
    });

    it('is never more than what is owed', async () => {
      await expect(transfer(OWED + 1)).rejects.toEqual(
        refused(ErrorCode.REFUND_ABOVE_OWED),
      );
      expect(transfers()).toEqual([]);
      expect(db.auditLogs).toEqual([]);
    });

    it('is settled by itself once staff refund all of it from the provider', async () => {
      await atProvider('re_1', 2000);
      expect(await list()).toEqual([
        expect.objectContaining({
          amountCents: OWED - 2000,
          refundedCents: 2000,
          reason: 'REFUNDED_OUTSIDE',
        }),
      ]);
      // Made after the list was read, it cannot be paid again by transfer.
      await expect(transfer(OWED, OWED)).rejects.toEqual(
        refused(ErrorCode.REFUND_OWED_CHANGED),
      );

      await atProvider('re_2', OWED - 2000);
      expect(await list()).toEqual([]);
      if (!isPromotion) expect(row().refundedCents).toBe(OWED);
    });

    it('is settled too when the whole payment is refunded', async () => {
      await atProvider('re_1', PAID);
      expect(await list()).toEqual([]);
      await fails('re_1');
      expect((await list())[0].amountCents).toBe(OWED);
    });

    it('is owed again, and staff are told, when the refund that settled it fails', async () => {
      await atProvider('re_1', OWED);
      await fails('re_1');

      expect(await list()).toEqual([
        expect.objectContaining({ amountCents: OWED, reason: 'FAILED' }),
      ]);
      expect(told()).toBe(1);
    });

    it('owes only what failed when a transfer gave back the rest', async () => {
      await atProvider('re_1', 2000);
      await transfer(OWED - 2000);
      expect(await list()).toEqual([]);

      await fails('re_1');

      expect(await list()).toEqual([
        expect.objectContaining({
          amountCents: 2000,
          transferredCents: OWED - 2000,
        }),
      ]);
      await transfer(2000);
      expect(await list()).toEqual([]);
    });

    it('is owed again when a refund of ours that staff counted on fails', async () => {
      // Asked for, the bank had not given it back when it was left to staff.
      await atProvider('re_ours', 3000);
      dispute('lost', 6000);
      if (!isPromotion) row().refundId = 're_ours';
      await nothingOwed();

      await fails('re_ours', isPromotion ? { promotionId: id } : {});

      // Only what failed: the rest, staff found was not owed.
      expect((await list())[0].amountCents).toBe(3000);
      expect(told()).toBe(1);
    });

    it('is not owed again when what fails had settled nothing', async () => {
      await atProvider('re_1', OWED);
      await atProvider('re_more', 2000);
      await fails('re_more');
      expect(await list()).toEqual([]);
      expect(Sentry.captureMessage).toHaveBeenLastCalledWith(
        expect.stringContaining('before they refund it again'),
        expect.anything(),
      );

      // Told late, when the provider no longer counted it.
      await fails('re_old');
      expect(await list()).toEqual([]);
    });

    it('is closed with nothing to give back, and a late failure does not open it', async () => {
      await nothingOwed();

      expect(await list()).toEqual([]);
      expect(transfers()).toEqual([]);
      expect(row().refundSkippedReason).toBe('nothing_owed');
      if (!isPromotion) expect(row().refundedCents).toBe(0);
      expect(db.auditLogs).toHaveLength(1);

      await fails('re_old');
      expect(await list()).toEqual([]);

      // Nor one made since for something else.
      await atProvider('re_more', 1000);
      await fails('re_more');
      expect(await list()).toEqual([]);
    });

    it('settled on a figure not true any more, is owed again once it is known', async () => {
      // Counted still, though it failed: its notice comes last.
      await atProvider('re_1', OWED - 1000);
      delete standing.re_1;
      Object.assign(payment(), { refundedCents: OWED });
      await atProvider('re_2', 2000);
      expect((await list())[0].amountCents).toBe(0);

      await fails('re_1');
      expect((await list())[0].amountCents).toBe(OWED - 2000);
      expect(told()).toBe(1);
    });

    it.each([
      ['open', [['needs_response', 6050]], { canSettle: false }],
      [
        'open, though another was lost',
        [
          ['lost', 40],
          ['under_review', 6000],
        ],
        { canSettle: false, takenBackCents: 40 },
      ],
    ] as const)(
      'waits for the bank while a dispute is %s',
      async (_what, disputes, shown) => {
        disputes.forEach(([status, cents], i) => {
          dispute(status, cents, `dp_${i}`);
        });
        expect(await list()).toEqual([
          expect.objectContaining({ reason: 'WAITING_BANK', ...shown }),
        ]);
        await expect(transfer(100)).rejects.toEqual(
          refused(ErrorCode.REFUND_WAITS_FOR_BANK),
        );
        await expect(nothingOwed()).rejects.toEqual(
          refused(ErrorCode.REFUND_WAITS_FOR_BANK),
        );
      },
    );

    it('stopped by a dispute nobody told of, may only be closed', async () => {
      row().refundSkippedReason = 'refund_failed: charge_disputed';
      expect(await list()).toEqual([
        expect.objectContaining({ reason: 'WAITING_BANK', canSettle: true }),
      ]);
      await expect(transfer(100)).rejects.toEqual(
        refused(ErrorCode.REFUND_WAITS_FOR_BANK),
      );
      await nothingOwed();
      expect(await list()).toEqual([]);
    });

    it.each([
      ['less than what was spent', 1000, OWED],
      ['nearly all', 11000, 1100],
      ['all of it', PAID, 0],
    ])(
      'owes no more than what is left when the bank took back %s',
      async (_what, cents, owed) => {
        dispute('lost', cents);
        expect(await list()).toEqual([
          expect.objectContaining({
            amountCents: owed,
            takenBackCents: cents,
            reason: 'DISPUTED_IN_PART',
          }),
        ]);
      },
    );

    it('is settled by sending what the bank left with us', async () => {
      dispute('lost', 11000);
      await transfer(1100);
      expect(await list()).toEqual([]);
    });

    it('is not owed again when a refund it never counted fails', async () => {
      Object.assign(
        row(),
        isPromotion ? { refundedAt: new Date() } : { closedAt: new Date() },
      );
      await fails('re_unknown');
      expect(isPromotion ? row().refundedAt : row().closedAt).not.toBeNull();
    });

    it('is still listed once the account is erased and its payment is not known', async () => {
      row().user = null;
      row().userId = null;
      db.transactions = [];

      expect(await list()).toEqual([
        expect.objectContaining({
          payer: null,
          amountCents: OWED,
          stripePaymentIntentId: null,
        }),
      ]);
      const both = await Promise.allSettled([
        transfer(OWED - 1, OWED),
        transfer(OWED - 1, OWED),
      ]);
      expect(both.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      await transfer(1);
      expect(await list()).toEqual([]);
      expect(db.transactions[0]).toMatchObject({
        amount: 1 - OWED,
        vatCents: 0,
      });
    });

    it('stopped by a dispute that is over, is owed again and staff are told to give it back', async () => {
      await atProvider('re_1', PAID);
      dispute('won', PAID);
      await fails('re_1', {}, 'charge_for_pending_refund_disputed');
      expect(await list()).toEqual([
        expect.objectContaining({ amountCents: OWED, canSettle: true }),
      ]);
      expect(Sentry.captureMessage).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('staff must refund it some other way'),
        expect.anything(),
      );
    });

    it('of ours, stopped by a dispute the bank gave the buyer in part, can be settled', async () => {
      Object.assign(row(), {
        refundSkippedAt: null,
        refundSkippedReason: null,
      });
      if (!isPromotion) Object.assign(row(), { refundId: 're_ours' });
      dispute('lost', 1000);
      await fails(
        're_ours',
        isPromotion ? { promotionId: id } : {},
        'charge_for_pending_refund_disputed',
      );
      expect(await list()).toEqual([
        expect.objectContaining({
          canSettle: true,
          reason: 'DISPUTED_IN_PART',
        }),
      ]);
      await transfer((await list())[0].amountCents);
      expect(await list()).toEqual([]);
    });

    it('given back before it was left to staff, waits for them to look at it', async () => {
      Object.assign(payment(), { refundedCents: OWED });
      expect(await list()).toEqual([
        expect.objectContaining({ amountCents: 0, refundedCents: OWED }),
      ]);
      // Nor does another refund, made or failed, settle it for them.
      standing.re_before = OWED;
      await atProvider('re_more', 1000);
      await fails('re_more');
      expect(await list()).toHaveLength(1);
      await nothingOwed();
      expect(await list()).toEqual([]);
      expect(row().refundSkippedReason).toBe('refund_failed');
    });

    if (isPromotion) {
      it('made by hand before the app gives back the rest, asks staff for nothing the app will do', async () => {
        Object.assign(row(), {
          refundSkippedAt: null,
          refundSkippedReason: null,
        });
        await atProvider('re_1', PAID);
        await fails('re_1');
        expect(await list()).toEqual([]);
        expect(Sentry.captureMessage).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining('the app refunds by itself what was not'),
          expect.anything(),
        );
        // Spent whole, the app has nothing to give back.
        Object.assign(row(), { budgetCents: 0 });
        await atProvider('re_2', PAID);
        await fails('re_2');
        expect(Sentry.captureMessage).toHaveBeenLastCalledWith(
          expect.stringContaining('staff must refund it some other way'),
          expect.anything(),
        );
      });
    }

    if (!isPromotion) {
      it('given back whole with its campaign over, owes only what it had not spent, and pays for it no more', async () => {
        db.campaigns.push({
          id: 'camp-1',
          status: 'REJECTED',
          spentCents: 3000,
          disputedAt: null,
        } as never);
        Object.assign(row(), {
          campaignId: 'camp-1',
          refundBudgetCents: null,
          refundSkippedAt: null,
          refundSkippedReason: null,
        });
        await atProvider('re_1', PAID);
        expect(row()).toMatchObject({
          refundBudgetCents: 7000,
          closedAt: expect.any(Date),
        });
        // Paid again, it counts from zero.
        Object.assign(db.campaigns[0], { status: 'ACTIVE', spentCents: 0 });
        await fails('re_1');
        expect((await list())[0].amountCents).toBe(8470);
        expect(row().refundBudgetCents).toBe(7000);
      });

      it('keeps the figure our own refund was made with', async () => {
        // A cent less than ours: the provider rounds on its own.
        Object.assign(row(), {
          closedAt: new Date(),
          refundedCents: OWED - 1,
          refundId: 're_ours',
        });
        await atProvider('re_ours', OWED - 1);
        await atProvider('re_more', 1000);
        await fails('re_more');
        expect(await list()).toEqual([]);
        expect(row().refundedCents).toBe(OWED - 1);
      });

      it('given back whole, is listed again though its campaign was erased', async () => {
        Object.assign(row(), {
          refundBudgetCents: null,
          refundSkippedAt: null,
        });
        await atProvider('re_1', PAID);
        await fails('re_1');
        expect((await list())[0].amountCents).toBe(PAID);
      });
    }
  },
);

describe('the list of the refunds left to staff', () => {
  it('puts both kinds together, the one waiting longest first, by pages', async () => {
    const db = new FakeAdCampaigns();
    const at = (day: number) => ({
      currency: 'EUR',
      user: null,
      refundSkippedReason: 'refund_failed',
      refundSkippedAt: new Date(Date.UTC(2027, 0, day)),
    });
    for (const day of [1, 3]) {
      db.promotions.push({
        id: `promo-${day}`,
        budgetCents: 500,
        refundedAt: null,
        ...at(day),
      });
    }
    db.payments.push({
      id: 'pay-2',
      ...NOT_GIVEN_BACK,
      budgetCents: 500,
      totalCents: null,
      refundBudgetCents: 500,
      ...at(2),
    } as never);
    // Settled already.
    db.promotions.push({
      id: 'promo-old',
      budgetCents: 500,
      ...at(1),
      refundedAt: new Date(),
    });
    const service = new AdminRefundsService(db.prisma() as never);
    const page = async (n: number) => {
      const { data, meta } = await service.getRefunds(n, 2);
      return [data.map(({ id }) => id), meta.total, meta.totalPages];
    };

    expect(await page(1)).toEqual([['promo-1', 'pay-2'], 3, 2]);
    expect(await page(2)).toEqual([['promo-3'], 3, 2]);
  });
});

describe('AdminRefundsController', () => {
  const id = '4f3d2c1b-0a9e-4d8c-b7a6-1234567890ab';
  const refunds = { getRefunds: vi.fn(), settle: vi.fn() };
  let app: INestApplication;

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminRefundsController],
      providers: [{ provide: AdminRefundsService, useValue: refunds }],
      guards: [
        { guard: AdminJwtAuthGuard, mode: 'admin' },
        { guard: AdminGuard, mode: 'allow' },
      ],
    });
  });
  afterAll(() => app.close());

  const post = (path: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1/admin/refunds/${path}/settle`)
      .set(ADMIN_BEARER)
      .send(body);

  it('is for staff with the payments permission, and settling asks who they are again', () => {
    const reflector = new Reflector();
    expect(
      reflector.get(STAFF_PERMISSIONS_KEY, AdminRefundsController),
    ).toEqual(['payments']);
    expect(
      reflector.get(ADMIN_STEP_UP_KEY, AdminRefundsController.prototype.settle),
    ).toBe(true);
  });

  it('answers 401 without a staff session', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/refunds').expect(401);
  });

  it('passes the page to the list', async () => {
    refunds.getRefunds.mockResolvedValue({ data: [], meta: {} });
    await request(app.getHttpServer())
      .get('/api/v1/admin/refunds?page=2&limit=10')
      .set(ADMIN_BEARER)
      .expect(200);
    expect(refunds.getRefunds).toHaveBeenCalledWith(2, 10);
  });

  it('settles with the note trimmed and the staff member who did it', async () => {
    refunds.settle.mockResolvedValue({ settled: true });

    await post(`PROMOTION/${id}`, {
      way: 'BANK_TRANSFER',
      amountCents: 605,
      owedCents: 605,
      note: '  Transfer of 12 January  ',
    }).expect(201);

    expect(refunds.settle).toHaveBeenCalledWith(
      expect.any(String),
      'PROMOTION',
      id,
      {
        way: 'BANK_TRANSFER',
        amountCents: 605,
        owedCents: 605,
        note: 'Transfer of 12 January',
      },
    );
  });

  it.each([
    ['a kind that does not exist', `OTHER/${id}`, {}],
    ['an id that is not one', 'PROMOTION/x', {}],
    ['no amount for a transfer', `PROMOTION/${id}`, { amountCents: undefined }],
    ['half a cent', `PROMOTION/${id}`, { amountCents: 1.5 }],
    ['not saying what was owed', `PROMOTION/${id}`, { owedCents: undefined }],
    ['no note', `PROMOTION/${id}`, { note: '          ' }],
    ['a way that does not exist', `PROMOTION/${id}`, { way: 'PROVIDER' }],
  ])('refuses %s', async (_what, path, over) => {
    refunds.settle.mockClear();
    await post(path, {
      way: 'BANK_TRANSFER',
      amountCents: 605,
      owedCents: 605,
      note: 'Transfer of 12 January',
      ...over,
    }).expect(400);
    expect(refunds.settle).not.toHaveBeenCalled();
  });
});
