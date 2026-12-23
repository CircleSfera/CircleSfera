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
import { AdReviewController } from './ad-review.controller.js';
import { AdReviewService } from './ad-review.service.js';

describe('AdReviewController', () => {
  let app: INestApplication;
  const review = { list: vi.fn(), decide: vi.fn() };
  const path = '/api/v1/admin/creatives';
  const submittedAt = '2026-03-10T12:00:00.000Z';

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdReviewController],
      providers: [{ provide: AdReviewService, useValue: review }],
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
    review.list.mockResolvedValue({ data: [], meta: {} });
    review.decide.mockResolvedValue({ id: TEST_UUID });
  });

  const decide = (body: object, id = TEST_UUID) =>
    request(app.getHttpServer())
      .patch(`${path}/${id}`)
      .set(ADMIN_BEARER)
      .send(body);

  it('is for staff who review content', async () => {
    expect(
      Reflect.getMetadata(STAFF_PERMISSIONS_KEY, AdReviewController),
    ).toEqual(['content']);
    await request(app.getHttpServer()).get(path).expect(401);
    await request(app.getHttpServer())
      .patch(`${path}/${TEST_UUID}`)
      .send({ decision: 'APPROVED', submittedAt })
      .expect(401);
    expect(review.list).not.toHaveBeenCalled();
    expect(review.decide).not.toHaveBeenCalled();
  });

  it('lists the state asked for', async () => {
    await request(app.getHttpServer())
      .get(`${path}?status=REJECTED&page=2&limit=5`)
      .set(ADMIN_BEARER)
      .expect(200);
    expect(review.list).toHaveBeenCalledWith('REJECTED', 2, 5);
    await request(app.getHttpServer())
      .get(`${path}?status=OTHER`)
      .set(ADMIN_BEARER)
      .expect(400);
  });

  it('decides as the member of staff of the session', async () => {
    await decide({
      decision: 'REJECTED',
      submittedAt,
      rule: 'ALCOHOL',
      reason: '  It advertises beer  ',
    }).expect(200);
    expect(review.decide).toHaveBeenCalledWith(TEST_ADMIN.adminId, TEST_UUID, {
      decision: 'REJECTED',
      submittedAt,
      rule: 'ALCOHOL',
      reason: 'It advertises beer',
    });
    await decide({
      decision: 'APPROVED',
      submittedAt,
      addressChecked: true,
    }).expect(200);
  });

  it.each([
    [{ decision: 'PENDING', submittedAt }],
    [{ decision: 'APPROVED' }],
    [{ decision: 'APPROVED', submittedAt: 'today' }],
    // A rejection names the rule and the facts.
    [{ decision: 'REJECTED', submittedAt }],
    [{ decision: 'REJECTED', submittedAt, rule: 'ALCOHOL' }],
    [{ decision: 'REJECTED', submittedAt, rule: 'ALCOHOL', reason: 'no' }],
    [
      {
        decision: 'REJECTED',
        submittedAt,
        rule: 'ALCOHOL',
        reason: '             ',
      },
    ],
    [
      {
        decision: 'REJECTED',
        submittedAt,
        rule: 'OTHER',
        reason: 'It is not nice at all',
      },
    ],
    [
      {
        decision: 'REJECTED',
        submittedAt,
        rule: 'ALCOHOL',
        reason: 'x'.repeat(501),
      },
    ],
  ])('refuses %o', async (body) => {
    await decide(body).expect(400);
    expect(review.decide).not.toHaveBeenCalled();
  });

  it('refuses an id that is not one', async () => {
    await decide({ decision: 'APPROVED', submittedAt }, 'x').expect(400);
  });
});
