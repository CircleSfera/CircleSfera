import type { INestApplication } from '@nestjs/common';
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
  AdminGuard,
  STAFF_PERMISSIONS_KEY,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  createControllerApp,
  TEST_ADMIN,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { AdAccessWithdrawalsController } from './ad-access-withdrawals.controller.js';
import { AdAccessWithdrawalsService } from './ad-access-withdrawals.service.js';

describe('AdAccessWithdrawalsController', () => {
  let app: INestApplication;
  const withdrawals = { list: vi.fn(), withdraw: vi.fn(), restore: vi.fn() };
  const path = '/api/v1/admin/creatives/withdrawals';
  const input = {
    profileId: TEST_UUID,
    reason: 'FRAUD',
    explanation: 'Three cards that were stolen',
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdAccessWithdrawalsController],
      providers: [
        { provide: AdAccessWithdrawalsService, useValue: withdrawals },
      ],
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
    withdrawals.list.mockResolvedValue({ data: [], meta: {} });
  });

  const withdraw = (body: object) =>
    request(app.getHttpServer()).post(path).set(ADMIN_BEARER).send(body);

  it('is for staff who review content', async () => {
    expect(
      Reflect.getMetadata(STAFF_PERMISSIONS_KEY, AdAccessWithdrawalsController),
    ).toEqual(['content']);
    await request(app.getHttpServer()).get(path).expect(401);
  });

  it('lists, withdraws and gives back', async () => {
    const http = request(app.getHttpServer());
    await http.get(`${path}?page=2&limit=20`).set(ADMIN_BEARER).expect(200);
    expect(withdrawals.list).toHaveBeenCalledWith(2, 20);
    await withdraw({ ...input, explanation: `  ${input.explanation} ` }).expect(
      204,
    );
    expect(withdrawals.withdraw).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      input,
    );
    await http
      .patch(`${path}/${TEST_UUID}/restore`)
      .set(ADMIN_BEARER)
      .expect(204);
    expect(withdrawals.restore).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      TEST_UUID,
    );
  });

  it.each([
    ['no Profile', { profileId: 'shop' }],
    ['a reason that is not of the list', { reason: 'BORING' }],
    ['no explanation', { explanation: '         ' }],
  ])('refuses %s', async (_what, change) => {
    await withdraw({ ...input, ...change }).expect(400);
    expect(withdrawals.withdraw).not.toHaveBeenCalled();
  });
});
