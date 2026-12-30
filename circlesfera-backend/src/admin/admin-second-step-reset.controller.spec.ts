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
import { SecondStepResetService } from '../auth/two-factor/second-step-reset.service.js';
import {
  ADMIN_BEARER,
  createControllerApp,
  TEST_ADMIN,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { AdminSecondStepResetController } from './admin-second-step-reset.controller.js';

const OTHER = '4f3d2c1b-0a9e-4d8c-b7a6-1234567890ab';

describe('AdminSecondStepResetController', () => {
  let app: INestApplication;
  const resets = { ofAccount: vi.fn(), start: vi.fn(), stopByStaff: vi.fn() };
  const started = {
    dateOfBirth: '1990-01-15',
    checks: ['RECENT_ACTIVITY'],
    note: 'Named three people they follow',
  };
  const post = (path: string, body: object = {}) =>
    request(app.getHttpServer())
      .post(`/api/v1/admin/users/${TEST_UUID}/${path}`)
      .set(ADMIN_BEARER)
      .send(body);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminSecondStepResetController],
      providers: [{ provide: SecondStepResetService, useValue: resets }],
      guards: [
        { guard: AdminJwtAuthGuard, mode: 'admin' },
        { guard: AdminGuard, mode: 'allow' },
      ],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is started by whoever may change accounts and confirms who they are again', () => {
    const reflector = new Reflector();
    const { getSignIns, start, stop } =
      AdminSecondStepResetController.prototype;
    expect(
      [getSignIns, start, stop].map((route) => [
        reflector.get(STAFF_PERMISSIONS_KEY, route),
        reflector.get(ADMIN_STEP_UP_KEY, route),
      ]),
    ).toEqual([
      [['users.read'], undefined],
      [['users.write'], true],
      [['users.write'], undefined],
    ]);
  });

  it('answers 401 without a staff session', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/admin/users/${TEST_UUID}/sign-ins`)
      .expect(401);
  });

  it('lists the sign-ins of the account', async () => {
    resets.ofAccount.mockResolvedValue([{ id: OTHER }]);
    await request(app.getHttpServer())
      .get(`/api/v1/admin/users/${TEST_UUID}/sign-ins`)
      .set(ADMIN_BEARER)
      .expect(200, [{ id: OTHER }]);
    expect(resets.ofAccount).toHaveBeenCalledWith(TEST_UUID);
  });

  it('starts one with the note trimmed, and stops one, by who did it', async () => {
    await post(`sign-ins/${OTHER}/second-step-reset`, {
      ...started,
      note: `  ${started.note} `,
    }).expect(201);
    await post(`second-step-resets/${OTHER}/stop`).expect(201);

    expect(resets.start.mock.calls).toEqual([
      [TEST_ADMIN.adminId, TEST_UUID, OTHER, started],
    ]);
    expect(resets.stopByStaff.mock.calls).toEqual([
      [TEST_ADMIN.adminId, TEST_UUID, OTHER],
    ]);
  });

  it.each([
    ['no date of birth', { dateOfBirth: undefined }],
    ['a day that does not exist', { dateOfBirth: '1990-02-30' }],
    ['a moment in place of a day', { dateOfBirth: '1990-01-15T10:00:00Z' }],
    ['nothing else checked', { checks: [] }],
    ['no list of what was checked', { checks: undefined }],
    ['the same twice', { checks: ['LAST_PAYMENT', 'LAST_PAYMENT'] }],
    ['one not in the list', { checks: ['LAST_PAYMENT', 'ID_CARD'] }],
    // Said by the server once it compares it, never by staff.
    [
      'the date of birth as checked',
      { checks: ['DATE_OF_BIRTH', 'LAST_PAYMENT'] },
    ],
    ['no note', { note: '            ' }],
    ['a note too long', { note: 'x'.repeat(501) }],
  ])(
    'refuses to start with %s, and does not say the date again',
    async (_, over) => {
      const { text } = await post(`sign-ins/${OTHER}/second-step-reset`, {
        ...started,
        ...over,
      }).expect(400);
      expect(resets.start).not.toHaveBeenCalled();
      expect(text).not.toContain('1990');
    },
  );
});
