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
import { AdminDisputesController } from './admin-disputes.controller.js';
import { AdminDisputesService } from './admin-disputes.service.js';

// The staff list of disputes: what it asks the database for, and its route.
describe('AdminDisputesService', () => {
  const prisma = {
    paymentDispute: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      updateMany: vi.fn(),
    },
    adminAuditLog: { create: vi.fn() },
    $transaction: vi.fn((run: (tx: unknown) => unknown) => run(prisma)),
  };
  const service = new AdminDisputesService(prisma as never);
  const query = () => prisma.paymentDispute.findMany.mock.calls[0][0];

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.paymentDispute.findMany.mockResolvedValue([]);
    prisma.paymentDispute.count.mockResolvedValue(0);
  });

  it('lists every dispute, open ones first and the one due soonest on top', async () => {
    await service.getDisputes();

    expect(query().where).toEqual({});
    expect(query().orderBy).toEqual([
      { closedAt: { sort: 'desc', nulls: 'first' } },
      { evidenceDueBy: { sort: 'asc', nulls: 'last' } },
      { openedAt: 'desc' },
    ]);
  });

  it('reads who paid from the dispute itself, so a plan invoice has an account too', async () => {
    await service.getDisputes();

    expect(query().select.user).toEqual({
      select: { id: true, email: true },
    });
  });

  it('filters open and closed disputes', async () => {
    await service.getDisputes(1, 20, 'open');
    expect(query().where).toEqual({ closedAt: null });

    prisma.paymentDispute.findMany.mockClear();
    await service.getDisputes(1, 20, 'closed');
    expect(query().where).toEqual({ closedAt: { not: null } });
  });

  it('always reports how many are open, whatever the filter', async () => {
    prisma.paymentDispute.count
      .mockResolvedValueOnce(9)
      .mockResolvedValueOnce(2);

    const result = await service.getDisputes(1, 20, 'closed');

    expect(prisma.paymentDispute.count).toHaveBeenLastCalledWith({
      where: { closedAt: null },
    });
    expect(result.meta).toEqual({
      total: 9,
      page: 1,
      limit: 20,
      totalPages: 1,
      openCount: 2,
    });
  });

  const AD = { id: 't1', type: 'AD_CAMPAIGN_PAYMENT', sender: { id: 'u1' } };
  it.each([
    ['a lost one of an ad', { status: 'lost', transaction: AD }, true],
    [
      'one settled already',
      { status: 'lost', transaction: AD, settledAt: new Date() },
      false,
    ],
    ['a won one', { status: 'won', transaction: AD }, false],
    [
      'one of a promotion',
      { status: 'lost', transaction: { ...AD, type: 'PROMOTION_PAYMENT' } },
      false,
    ],
    [
      'one of an erased account',
      { status: 'lost', transaction: { ...AD, sender: null } },
      false,
    ],
    ['one of a plan', { status: 'lost', transaction: null }, false],
  ])(
    'says whether %s stops the person from buying',
    async (_what, row, stops) => {
      prisma.paymentDispute.findMany.mockResolvedValue([
        { settledAt: null, ...row },
      ] as never);

      const { data } = await service.getDisputes();

      expect(data[0].stopsBuying).toBe(stops);
      expect(data[0]).not.toHaveProperty('settledAt');
    },
  );

  it('settles a lost one of an ad, once, with who did it and how', async () => {
    prisma.paymentDispute.updateMany.mockResolvedValueOnce({ count: 1 });
    await service.settleDispute('admin-1', 'd1', 'Paid by transfer');

    expect(prisma.paymentDispute.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'd1',
        status: 'lost',
        settledAt: null,
        transaction: { type: 'AD_CAMPAIGN_PAYMENT', senderId: { not: null } },
      },
      data: { settledAt: expect.any(Date) },
    });
    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: {
        adminId: 'admin-1',
        action: 'DISPUTE_SETTLED',
        targetType: 'DISPUTE',
        targetId: 'd1',
        details: JSON.stringify({ note: 'Paid by transfer' }),
      },
    });
  });

  it('settles nothing that is open, won or settled already', async () => {
    prisma.paymentDispute.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.settleDispute('admin-1', 'd1', 'Paid by transfer'),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DISPUTE_NOT_TO_SETTLE });
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });
});

describe('AdminDisputesController', () => {
  let app: INestApplication;
  const mockService = { getDisputes: vi.fn(), settleDispute: vi.fn() };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminDisputesController],
      providers: [{ provide: AdminDisputesService, useValue: mockService }],
      guards: [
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
    mockService.getDisputes.mockResolvedValue({ data: [], meta: {} });
  });

  it('requires the payments permission', () => {
    expect(
      new Reflector().get(STAFF_PERMISSIONS_KEY, AdminDisputesController),
    ).toEqual(['payments']);
  });

  it('answers 401 without a staff session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/disputes')
      .expect(401);
  });

  it('passes the page and the state to the list', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/disputes?page=2&limit=10&state=open')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(mockService.getDisputes).toHaveBeenCalledWith(2, 10, 'open');
  });

  it('settles one with its note, after asking again who they are', async () => {
    const id = '4f3d2c1b-0a9e-4d8c-b7a6-1234567890ab';
    mockService.settleDispute.mockResolvedValue({ settled: true });
    const post = (note: string) =>
      request(app.getHttpServer())
        .post(`/api/v1/admin/disputes/${id}/settle`)
        .set(ADMIN_BEARER)
        .send({ note });

    await post(' Paid by transfer ').expect(201);
    expect(mockService.settleDispute).toHaveBeenCalledWith(
      expect.any(String),
      id,
      'Paid by transfer',
    );
    await post('short').expect(400);
    expect(mockService.settleDispute).toHaveBeenCalledOnce();
    expect(
      new Reflector().get(
        ADMIN_STEP_UP_KEY,
        AdminDisputesController.prototype.settleDispute,
      ),
    ).toBe(true);
  });

  it('rejects a state that does not exist', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/disputes?state=won')
      .set(ADMIN_BEARER)
      .expect(400);
  });
});
