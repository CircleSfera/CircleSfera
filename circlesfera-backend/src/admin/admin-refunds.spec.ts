import { ErrorCode } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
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
  ADMIN_BEARER,
  createControllerApp,
} from '../common/testing/http-controller.js';
import { AdminRefundsController } from './admin-refunds.controller.js';
import { AdminRefundsService } from './admin-refunds.service.js';

const payer = { id: 'u1', email: 'ana@example.com' };
const promotion = (over = {}) => ({
  id: 'promo-1',
  budgetCents: 605,
  currency: 'EUR',
  refundSkippedAt: new Date('2027-01-10T10:00:00Z'),
  refundSkippedReason: 'refund_failed',
  user: payer,
  userId: 'u1',
  ...over,
});
const adPayment = (over = {}) => ({
  id: 'pay-1',
  budgetCents: 5000,
  totalCents: 6050,
  refundBudgetCents: 2000,
  currency: 'EUR',
  refundSkippedAt: new Date('2027-01-09T10:00:00Z'),
  refundSkippedReason: 'StripeInvalidRequestError: charge_expired',
  user: payer,
  userId: 'u1',
  ...over,
});

const paid = (over = {}, stripePaymentIntentId = 'pi_a') => ({
  id: 'tx-1',
  promotionId: null,
  adPaymentId: 'pay-1',
  amount: 6050,
  vatCents: 1050,
  refundedCents: 0,
  currency: 'EUR',
  stripePaymentIntentId,
  ...over,
});
const lost = (amountCents: number, currency = 'EUR') => ({
  stripePaymentIntentId: 'pi_a',
  status: 'lost',
  amountCents,
  currency,
});

const prisma = {
  promotion: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  },
  adCampaignPayment: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  },
  transaction: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  paymentDispute: { findMany: vi.fn() },
  adminAuditLog: { create: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
};
const service = new AdminRefundsService(prisma as never);

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation((run: (tx: unknown) => unknown) =>
    run(prisma),
  );
  prisma.promotion.findMany.mockResolvedValue([promotion()]);
  prisma.promotion.findFirst.mockResolvedValue(promotion());
  prisma.promotion.count.mockResolvedValue(1);
  prisma.promotion.updateMany.mockResolvedValue({ count: 1 });
  prisma.adCampaignPayment.findMany.mockResolvedValue([adPayment()]);
  prisma.adCampaignPayment.findFirst.mockResolvedValue(adPayment());
  prisma.adCampaignPayment.count.mockResolvedValue(1);
  prisma.adCampaignPayment.updateMany.mockResolvedValue({ count: 1 });
  prisma.transaction.findMany.mockResolvedValue([
    paid({ promotionId: 'promo-1', adPaymentId: null }, 'pi_p'),
    paid(),
  ]);
  prisma.transaction.findFirst.mockResolvedValue({ id: 'tx-1' });
  prisma.transaction.findUnique.mockResolvedValue(paid());
  prisma.paymentDispute.findMany.mockResolvedValue([]);
});

describe('the refunds left to staff', () => {
  it('lists both kinds, the one waiting longest first, with its VAT and its payment', async () => {
    const { data, meta } = await service.getRefunds();

    expect(data).toEqual([
      {
        kind: 'AD_CAMPAIGN',
        id: 'pay-1',
        amountCents: 2420,
        refundedCents: 0,
        takenBackCents: 0,
        currency: 'EUR',
        reason: 'FAILED',
        canSettle: true,
        since: adPayment().refundSkippedAt,
        payer,
        stripePaymentIntentId: 'pi_a',
      },
      {
        kind: 'PROMOTION',
        id: 'promo-1',
        amountCents: 605,
        refundedCents: 0,
        takenBackCents: 0,
        currency: 'EUR',
        reason: 'FAILED',
        canSettle: true,
        since: promotion().refundSkippedAt,
        payer,
        stripePaymentIntentId: 'pi_p',
      },
    ]);
    expect(meta).toEqual({ total: 2, page: 1, limit: 20, totalPages: 1 });
  });

  it('asks only for the ones nobody has settled', async () => {
    await service.getRefunds();

    expect(prisma.promotion.findMany.mock.calls[0][0].where).toEqual({
      refundSkippedAt: { not: null },
      refundedAt: null,
      budgetCents: { gt: 0 },
    });
    expect(prisma.adCampaignPayment.findMany.mock.calls[0][0].where).toEqual({
      refundSkippedAt: { not: null },
      closedAt: null,
      refundBudgetCents: { gt: 0 },
    });
  });

  it('shows the second page of the two lists put together', async () => {
    const { data } = await service.getRefunds(2, 1);

    expect(prisma.promotion.findMany.mock.calls[0][0].take).toBe(2);
    expect(prisma.adCampaignPayment.findMany.mock.calls[0][0].take).toBe(2);
    expect(data.map(({ id }) => id)).toEqual(['promo-1']);
  });

  it.each([
    ['StripeInvalidRequestError: charge_disputed', 'WAITING_BANK'],
    ['refund_failed: charge_disputed', 'WAITING_BANK'],
    ['StripeCardError: expired_card', 'FAILED'],
    [null, 'FAILED'],
  ])('says what %s asks of staff: %s', async (refundSkippedReason, reason) => {
    prisma.promotion.findMany.mockResolvedValue([
      promotion({ refundSkippedReason }),
    ]);
    prisma.adCampaignPayment.findMany.mockResolvedValue([]);

    const { data } = await service.getRefunds();

    expect(data[0].reason).toBe(reason);
  });

  it.each([
    ['nothing was refunded', {}, [], 2420, 'FAILED'],
    [
      'a part was refunded',
      { refundedCents: 1000 },
      [],
      1420,
      'REFUNDED_OUTSIDE',
    ],
    ['more was refunded', { refundedCents: 3000 }, [], 0, 'REFUNDED_OUTSIDE'],
    [
      'the bank took back nearly all',
      {},
      [lost(4000), lost(1000)],
      1050,
      'DISPUTED_IN_PART',
    ],
    [
      'the bank took back less than what was spent',
      {},
      [lost(1000)],
      2420,
      'DISPUTED_IN_PART',
    ],
    [
      'it was taken back in another currency',
      {},
      [lost(10, 'USD')],
      0,
      'DISPUTED_IN_PART',
    ],
  ])(
    'says what is owed when %s',
    async (_what, over, disputes, owed, reason) => {
      prisma.transaction.findMany.mockResolvedValue([paid(over)]);
      prisma.paymentDispute.findMany.mockResolvedValue(disputes);

      const { data } = await service.getRefunds();

      expect(data[0]).toMatchObject({
        amountCents: owed,
        reason,
        refundedCents: paid(over).refundedCents,
        takenBackCents: disputes.reduce((sum, one) => sum + one.amountCents, 0),
      });
    },
  );

  it('waits for the bank whatever left it to staff', async () => {
    prisma.paymentDispute.findMany.mockResolvedValue([
      lost(40),
      { ...lost(6010), status: 'under_review' },
    ]);

    const { data } = await service.getRefunds();

    expect(data[0].canSettle).toBe(false);
    expect(data.map(({ reason }) => reason)).toEqual([
      'WAITING_BANK',
      'FAILED',
    ]);
  });

  it('still lists one of an erased account, whose payment is not known', async () => {
    prisma.promotion.findMany.mockResolvedValue([]);
    prisma.adCampaignPayment.findMany.mockResolvedValue([
      adPayment({ user: null, totalCents: null }),
    ]);
    prisma.transaction.findMany.mockResolvedValue([]);

    const { data } = await service.getRefunds();

    expect(data[0]).toMatchObject({
      payer: null,
      amountCents: 2000,
      stripePaymentIntentId: null,
    });
  });
});

describe('settling one', () => {
  const transfer = {
    way: 'BANK_TRANSFER' as const,
    amountCents: 2420,
    note: 'Transfer of 12 January',
  };

  it('closes the payment, with the line of the transfer in the ledger and who did it', async () => {
    await service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', transfer);

    expect(prisma.adCampaignPayment.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'pay-1',
        refundSkippedAt: { not: null },
        closedAt: null,
        refundBudgetCents: { gt: 0 },
      },
      data: { closedAt: expect.any(Date), refundedCents: 2420 },
    });
    expect(prisma.transaction.create).toHaveBeenCalledWith({
      data: {
        type: 'AD_CAMPAIGN_PAYMENT',
        amount: -2420,
        vatCents: -420,
        currency: 'EUR',
        status: 'REFUNDED',
        senderId: 'u1',
        adPaymentId: 'pay-1',
        description: 'Refund by bank transfer',
      },
    });
    const { data } = prisma.adminAuditLog.create.mock.calls[0][0];
    expect(data).toMatchObject({
      adminId: 'admin-1',
      action: 'REFUND_SETTLED',
      targetType: 'AD_PAYMENT',
      targetId: 'pay-1',
    });
    expect(JSON.parse(data.details)).toEqual({
      way: 'BANK_TRANSFER',
      amountCents: 2420,
      owedCents: 2420,
      currency: 'EUR',
      reason: 'StripeInvalidRequestError: charge_expired',
      note: 'Transfer of 12 January',
    });
  });

  it('marks a promotion as refunded and confirmed, so no job asks the bank about it', async () => {
    prisma.transaction.findUnique.mockResolvedValue(
      paid({ amount: 1210, vatCents: null }, 'pi_p'),
    );

    await service.settle('admin-1', 'PROMOTION', 'promo-1', {
      ...transfer,
      amountCents: 605,
    });

    expect(prisma.promotion.updateMany.mock.calls[0][0].data).toEqual({
      refundedAt: expect.any(Date),
      refundConfirmedAt: expect.any(Date),
    });
    expect(prisma.transaction.create.mock.calls[0][0].data).toMatchObject({
      type: 'PROMOTION_PAYMENT',
      amount: -605,
      vatCents: 0,
      promotionId: 'promo-1',
    });
  });

  it.each([
    ['nothing was owed', 0, { refundedCents: 0 }, 'nothing_owed'],
    // The bank may still refuse that refund, and it is owed again.
    ['the provider refunded it', 2420, {}, undefined],
  ])(
    'writes no line in the ledger when %s',
    async (_what, refundedCents, inAds, refundSkippedReason) => {
      prisma.transaction.findUnique.mockResolvedValue(paid({ refundedCents }));
      const none = { way: 'NOTHING_OWED' as const, note: transfer.note };

      await service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', none);
      await service.settle('admin-1', 'PROMOTION', 'promo-1', none);

      expect(prisma.transaction.create).not.toHaveBeenCalled();
      expect(prisma.adCampaignPayment.updateMany.mock.calls[0][0].data).toEqual(
        { closedAt: expect.any(Date), ...inAds },
      );
      const { data } = prisma.promotion.updateMany.mock.calls[0][0];
      expect(data.refundSkippedReason).toBe(refundSkippedReason);
      expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(2);
    },
  );

  it('holds the payment before looking at its disputes', async () => {
    await service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', transfer);

    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.paymentDispute.findMany.mock.invocationCallOrder[0],
    );
  });

  const nothingWritten = () => {
    expect(prisma.transaction.create).not.toHaveBeenCalled();
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  };

  it('refuses while the bank has not decided a dispute', async () => {
    prisma.paymentDispute.findMany.mockResolvedValue([
      lost(40),
      { status: 'needs_response', amountCents: 6050, currency: 'EUR' },
    ]);

    await expect(
      service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', transfer),
    ).rejects.toMatchObject({ errorCode: ErrorCode.REFUND_WAITS_FOR_BANK });
    nothingWritten();
  });

  it('refuses one a dispute stopped, which is refunded by itself if it is won', async () => {
    prisma.promotion.findFirst.mockResolvedValue(
      promotion({ refundSkippedReason: 'refund_failed: charge_disputed' }),
    );

    await expect(
      service.settle('admin-1', 'PROMOTION', 'promo-1', {
        ...transfer,
        amountCents: 605,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.REFUND_WAITS_FOR_BANK });
    nothingWritten();

    // With no dispute open, staff may still close it with nothing given back.
    await service.settle('admin-1', 'PROMOTION', 'promo-1', {
      way: 'NOTHING_OWED',
      note: transfer.note,
    });
    expect(prisma.promotion.updateMany).toHaveBeenCalledOnce();
  });

  it('refuses to pay again what the bank gave back whole', async () => {
    prisma.paymentDispute.findMany.mockResolvedValue([lost(6050)]);

    await expect(
      service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', {
        ...transfer,
        amountCents: 1,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.REFUND_ABOVE_OWED });
    nothingWritten();
    await service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', {
      way: 'NOTHING_OWED',
      note: transfer.note,
    });
    expect(prisma.adminAuditLog.create).toHaveBeenCalledOnce();
  });

  it('refuses more than what is owed, VAT included', async () => {
    await expect(
      service.settle('admin-1', 'AD_CAMPAIGN', 'pay-1', {
        ...transfer,
        amountCents: 2421,
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.REFUND_ABOVE_OWED });
    nothingWritten();
  });

  it.each(['PROMOTION' as const, 'AD_CAMPAIGN' as const])(
    'settles a %s once: the second is told so',
    async (kind) => {
      const own = { ...transfer, amountCents: 605 };
      prisma.promotion.updateMany.mockResolvedValue({ count: 0 });
      prisma.adCampaignPayment.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.settle('admin-1', kind, 'x', own),
      ).rejects.toMatchObject({ errorCode: ErrorCode.REFUND_ALREADY_SETTLED });

      prisma.promotion.findFirst.mockResolvedValue(null);
      prisma.adCampaignPayment.findFirst.mockResolvedValue(null);
      await expect(
        service.settle('admin-1', kind, 'x', own),
      ).rejects.toMatchObject({ errorCode: ErrorCode.REFUND_ALREADY_SETTLED });
      nothingWritten();
    },
  );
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
      note: '  Transfer of 12 January  ',
    }).expect(201);

    expect(refunds.settle).toHaveBeenCalledWith(
      expect.any(String),
      'PROMOTION',
      id,
      {
        way: 'BANK_TRANSFER',
        amountCents: 605,
        note: 'Transfer of 12 January',
      },
    );
  });

  it.each([
    ['a kind that does not exist', `OTHER/${id}`, {}],
    ['an id that is not one', 'PROMOTION/x', {}],
    ['no amount for a transfer', `PROMOTION/${id}`, { amountCents: undefined }],
    ['half a cent', `PROMOTION/${id}`, { amountCents: 1.5 }],
    ['no note', `PROMOTION/${id}`, { note: '          ' }],
    ['a way that does not exist', `PROMOTION/${id}`, { way: 'PROVIDER' }],
  ])('refuses %s', async (_what, path, over) => {
    refunds.settle.mockClear();
    await post(path, {
      way: 'BANK_TRANSFER',
      amountCents: 605,
      note: 'Transfer of 12 January',
      ...over,
    }).expect(400);
    expect(refunds.settle).not.toHaveBeenCalled();
  });
});
