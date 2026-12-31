import {
  BadRequestException,
  type INestApplication,
  InternalServerErrorException,
} from '@nestjs/common';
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
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { IdentityVerifiedGuard } from '../auth/guards/identity-verified.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  BEARER,
  createControllerApp,
  TEST_USER,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { PaymentNoticesService } from './payment-notices.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PlanChangeService } from './plan-change.service.js';
import { PlanStatusService } from './plan-status.service.js';
import { PlanWithdrawalService } from './plan-withdrawal.service.js';

describe('PaymentsController', () => {
  let app: INestApplication;

  const mockService = {
    findAllPlans: vi.fn(),
    createCheckout: vi.fn(),
    getPortalUrl: vi.fn(),
    getBillingStatus: vi.fn(),
    cancelPlan: vi.fn(),
    resumePlan: vi.fn(),
    withdrawPlan: vi.fn(),
    switchPlanToYearly: vi.fn(),
    previewPlanChange: vi.fn(),
    changePlan: vi.fn(),
    keepPlan: vi.fn(),
    getLedgerCsv: vi.fn(),
    constructEvent: vi.fn(),
    processWebhookEvent: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [PaymentsController],
      providers: [
        PaymentsService,
        PlanStatusService,
        PlanChangeService,
        PlanWithdrawalService,
        PaymentNoticesService,
      ].map((provide) => ({ provide, useValue: mockService })),
      guards: [
        { guard: JwtAuthGuard, mode: 'session' },
        { guard: IdentityVerifiedGuard, mode: 'session' },
        { guard: AdminJwtAuthGuard, mode: 'admin' },
        { guard: AdminGuard, mode: 'allow' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists plans without a caller identity', async () => {
    mockService.findAllPlans.mockResolvedValue([]);

    const res = await request(app.getHttpServer())
      .get('/api/v1/payments/plans')
      .expect(200);

    expect(res.body).toEqual([]);
    expect(mockService.findAllPlans).toHaveBeenCalledWith();
  });

  it('rejects checkout without a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/checkout')
      .send({
        planId: TEST_UUID,
        billingCycle: 'YEARLY',
        withdrawalConsent: true,
      })
      .expect(401);

    expect(mockService.createCheckout).not.toHaveBeenCalled();
  });

  it('rejects checkout with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/checkout')
      .set(BEARER)
      .send({
        withdrawalConsent: true,
        planId: TEST_UUID,
        billingCycle: 'YEARLY',
        amountCents: 999,
      })
      .expect(400);

    expect(mockService.createCheckout).not.toHaveBeenCalled();
  });

  it('starts checkout as the session userId', async () => {
    mockService.createCheckout.mockResolvedValue({
      url: 'https://example.com',
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/payments/checkout')
      .set(BEARER)
      .send({
        planId: TEST_UUID,
        billingCycle: 'YEARLY',
        withdrawalConsent: true,
      })
      .expect(201);

    expect(res.body).toEqual({ url: 'https://example.com' });
    expect(mockService.createCheckout).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_UUID,
      'YEARLY',
      // For the Profile in use.
      TEST_USER.profileId,
    );
  });

  it('reads portal, status and ledger as the session userId', async () => {
    mockService.getPortalUrl.mockResolvedValue({ url: 'https://example.com' });
    mockService.getBillingStatus.mockResolvedValue({ plan: null });
    mockService.getLedgerCsv.mockResolvedValue('id,amount\n');

    const portal = await request(app.getHttpServer())
      .get('/api/v1/payments/portal')
      .set(BEARER)
      .expect(200);
    expect(portal.body).toEqual({ url: 'https://example.com' });

    const status = await request(app.getHttpServer())
      .get('/api/v1/payments/status')
      .set(BEARER)
      .expect(200);
    expect(status.body).toEqual({ plan: null });

    const ledger = await request(app.getHttpServer())
      .get('/api/v1/payments/ledger')
      .set(BEARER)
      .expect(200);
    expect(ledger.text).toBe('id,amount\n');

    expect(mockService.getPortalUrl).toHaveBeenCalledWith(TEST_USER.userId);
    expect(mockService.getBillingStatus).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
    expect(mockService.getLedgerCsv).toHaveBeenCalledWith(TEST_USER.userId);
  });

  it('cancels the plan of the session Profile, for the person who pays it', async () => {
    mockService.cancelPlan.mockResolvedValue({ hasActiveSubscription: true });

    const res = await request(app.getHttpServer())
      .post('/api/v1/payments/plan/cancel')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual({ hasActiveSubscription: true });
    expect(mockService.cancelPlan).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
  });

  it('resumes the plan of the session Profile, for the person who pays it', async () => {
    mockService.resumePlan.mockResolvedValue({ hasActiveSubscription: true });

    const res = await request(app.getHttpServer())
      .post('/api/v1/payments/plan/resume')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual({ hasActiveSubscription: true });
    expect(mockService.resumePlan).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
  });

  it('cancels and resumes the Edits Studio Pro add-on of the session Profile apart from its plan', async () => {
    mockService.cancelPlan.mockResolvedValue({ hasActiveSubscription: true });
    mockService.resumePlan.mockResolvedValue({ hasActiveSubscription: true });

    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/studio-pro/cancel')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/studio-pro/resume')
      .set(BEARER)
      .expect(200);

    expect(mockService.cancelPlan).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
      true,
    );
    expect(mockService.resumePlan).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
      true,
    );
  });

  it('withdraws from the plan, and apart from it the add-on, of the session Profile, for the person who pays it', async () => {
    mockService.withdrawPlan.mockResolvedValue({
      hasActiveSubscription: false,
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/payments/plan/withdraw')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/studio-pro/withdraw')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual({ hasActiveSubscription: false });
    expect(mockService.withdrawPlan).toHaveBeenNthCalledWith(
      1,
      TEST_USER.userId,
      TEST_USER.profileId,
    );
    expect(mockService.withdrawPlan).toHaveBeenNthCalledWith(
      2,
      TEST_USER.userId,
      TEST_USER.profileId,
      true,
    );
  });

  it('refuses to withdraw from a plan or the add-on without a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/withdraw')
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/studio-pro/withdraw')
      .expect(401);
    expect(mockService.withdrawPlan).not.toHaveBeenCalled();
  });

  it('refuses to cancel the add-on without a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/studio-pro/cancel')
      .expect(401);
  });

  it('refuses to resume a plan without a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/resume')
      .expect(401);
    expect(mockService.resumePlan).not.toHaveBeenCalled();
  });

  it('rejects the admin ledger with a user session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/payments/admin/ledger')
      .set(BEARER)
      .expect(401);

    expect(mockService.getLedgerCsv).not.toHaveBeenCalled();
  });

  it('exports the admin ledger with an admin session', async () => {
    mockService.getLedgerCsv.mockResolvedValue('id,amount\n');

    const res = await request(app.getHttpServer())
      .get('/api/v1/payments/admin/ledger')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(res.text).toBe('id,amount\n');
    expect(mockService.getLedgerCsv).toHaveBeenCalledWith();
  });

  it('rejects a webhook without stripe-signature', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/payments/webhook')
      .send({ id: 'evt_test' })
      .expect(400);

    expect(mockService.constructEvent).not.toHaveBeenCalled();
  });

  it('verifies and processes a webhook event', async () => {
    const event = { id: 'evt_test', type: 'checkout.session.completed' };
    mockService.constructEvent.mockReturnValue(event);
    mockService.processWebhookEvent.mockResolvedValue(undefined);

    const res = await request(app.getHttpServer())
      .post('/api/v1/payments/webhook')
      .set('stripe-signature', 'sig-1')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ id: 'evt_test' }))
      .expect(200);

    expect(res.body).toEqual({ received: true });
    expect(mockService.constructEvent).toHaveBeenCalled();
    const [rawBody, sig] = mockService.constructEvent.mock.calls[0];
    expect(Buffer.isBuffer(rawBody)).toBe(true);
    expect(sig).toBe('sig-1');
    expect(mockService.processWebhookEvent).toHaveBeenCalledWith(event);
  });

  it('maps unexpected webhook errors to 5xx so Stripe can retry', async () => {
    mockService.constructEvent.mockReturnValue({ id: 'evt_test' });
    mockService.processWebhookEvent.mockRejectedValue(new Error('downstream'));
    const controller = app.get(PaymentsController);
    vi.spyOn((controller as any).logger, 'error').mockImplementation(() => {});

    await request(app.getHttpServer())
      .post('/api/v1/payments/webhook')
      .set('stripe-signature', 'sig-1')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ id: 'evt_test' }))
      .expect(500);
  });

  it('throws BadRequestException when rawBody is missing on request', async () => {
    const controller = app.get(PaymentsController);
    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 'sig-1' },
      } as any),
    ).rejects.toThrow('rawBody not found');
  });

  it('re-throws BadRequestException and InternalServerErrorException directly', async () => {
    const controller = app.get(PaymentsController);
    mockService.constructEvent.mockImplementationOnce(() => {
      throw new BadRequestException('Invalid signature format');
    });

    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 'sig-1' },
        rawBody: Buffer.from('{}'),
      } as any),
    ).rejects.toThrow('Invalid signature format');

    mockService.constructEvent.mockImplementationOnce(() => {
      throw new InternalServerErrorException(
        'Critical stripe configuration error',
      );
    });

    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 'sig-1' },
        rawBody: Buffer.from('{}'),
      } as any),
    ).rejects.toThrow('Critical stripe configuration error');
  });

  it('handles non-Error thrown objects during webhook handling', async () => {
    const controller = app.get(PaymentsController);
    vi.spyOn((controller as any).logger, 'error').mockImplementation(() => {});
    mockService.constructEvent.mockImplementationOnce(() => {
      throw 'raw string failure';
    });

    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 'sig-1' },
        rawBody: Buffer.from('{}'),
      } as any),
    ).rejects.toThrow('Unknown error');
  });

  it('moves the plan of the session Profile to yearly, for the person who pays it, only with the consent', async () => {
    mockService.switchPlanToYearly.mockResolvedValue({ paymentUrl: null });

    const res = await request(app.getHttpServer())
      .post('/api/v1/payments/plan/yearly')
      .set(BEARER)
      .send({ withdrawalConsent: true })
      .expect(200);

    expect(res.body).toEqual({ paymentUrl: null });
    expect(mockService.switchPlanToYearly).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );

    mockService.switchPlanToYearly.mockClear();
    for (const body of [{}, { withdrawalConsent: false }]) {
      await request(app.getHttpServer())
        .post('/api/v1/payments/plan/yearly')
        .set(BEARER)
        .send(body)
        .expect(400);
    }
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/yearly')
      .send({ withdrawalConsent: true })
      .expect(401);
    expect(mockService.switchPlanToYearly).not.toHaveBeenCalled();
  });

  it('says what a change of plan means for the plan of the session Profile', async () => {
    mockService.previewPlanChange.mockResolvedValue({ amountDueCents: 1233 });
    const res = await request(app.getHttpServer())
      .get(`/api/v1/payments/plan/change?planId=${TEST_UUID}`)
      .set(BEARER)
      .expect(200);
    expect(res.body).toEqual({ amountDueCents: 1233 });
    expect(mockService.previewPlanChange).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
      TEST_UUID,
    );
    await request(app.getHttpServer())
      .get('/api/v1/payments/plan/change?planId=x')
      .set(BEARER)
      .expect(400);
    await request(app.getHttpServer())
      .get(`/api/v1/payments/plan/change?planId=${TEST_UUID}`)
      .expect(401);
  });

  it('changes the plan of the session Profile, a higher-priced one only with the amount shown and the consent', async () => {
    mockService.changePlan.mockResolvedValue({ pending: false });
    const now = {
      planId: TEST_UUID,
      direction: 'up',
      amountDueCents: 1233,
      withdrawalConsent: true,
    };
    const later = { planId: TEST_UUID, direction: 'down' };
    for (const body of [now, later]) {
      await request(app.getHttpServer())
        .post('/api/v1/payments/plan/change')
        .set(BEARER)
        .send(body)
        .expect(200);
      expect(mockService.changePlan).toHaveBeenLastCalledWith(
        TEST_USER.userId,
        TEST_USER.profileId,
        expect.objectContaining(body),
      );
    }
    mockService.changePlan.mockClear();
    for (const body of [
      { ...now, withdrawalConsent: false },
      { ...now, withdrawalConsent: undefined },
      { ...now, amountDueCents: undefined },
      { ...now, amountDueCents: -1 },
      { ...now, amountDueCents: 1.5 },
      { ...later, direction: 'sideways' },
      { ...later, planId: 'x' },
      { ...now, priceCents: 1 },
    ]) {
      await request(app.getHttpServer())
        .post('/api/v1/payments/plan/change')
        .set(BEARER)
        .send(body)
        .expect(400);
    }
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/change')
      .send(now)
      .expect(401);
    expect(mockService.changePlan).not.toHaveBeenCalled();
  });

  it('takes back the coming plan of the session Profile', async () => {
    mockService.keepPlan.mockResolvedValue({ hasActiveSubscription: true });
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/change/undo')
      .set(BEARER)
      .expect(200);
    expect(mockService.keepPlan).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
    await request(app.getHttpServer())
      .post('/api/v1/payments/plan/change/undo')
      .expect(401);
  });

  it('refuses a plan checkout without the withdrawal consent', async () => {
    for (const withdrawalConsent of [undefined, false]) {
      await request(app.getHttpServer())
        .post('/api/v1/payments/checkout')
        .set(BEARER)
        .send({
          planId: TEST_UUID,
          billingCycle: 'MONTHLY',
          ...(withdrawalConsent !== undefined && { withdrawalConsent }),
        })
        .expect(400);
    }

    expect(mockService.createCheckout).not.toHaveBeenCalled();
  });
});
