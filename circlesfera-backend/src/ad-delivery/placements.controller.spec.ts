import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { isCsrfExempt } from '../common/config/csrf.config.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { AdDeliveryService } from './ad-delivery.service.js';
import { PlacementsController } from './placements.controller.js';

describe('PlacementsController', () => {
  let app: INestApplication;
  const delivery = {
    recordView: vi.fn().mockResolvedValue({ success: true }),
    recordClick: vi.fn().mockResolvedValue({ success: true }),
  };
  const tell = (path: string) =>
    request(app.getHttpServer()).post(`/api/v1/placements/${path}`);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [PlacementsController],
      providers: [{ provide: AdDeliveryService, useValue: delivery }],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });
  afterAll(async () => {
    await app.close();
  });

  it('needs a session and the CSRF token, and a real id', async () => {
    await tell(`${TEST_UUID}/seen`).expect(401);
    await tell('not-an-id/seen').set(BEARER).expect(400);
    expect(isCsrfExempt(`/api/v1/placements/${TEST_UUID}/seen`)).toBe(false);
    expect(delivery.recordView).not.toHaveBeenCalled();
  });

  it('counts for the person of the session, whatever the request says', async () => {
    const body = { userId: 'somebody-else' };
    await tell(`${TEST_UUID}/seen`).set(BEARER).send(body).expect(201);
    await tell(`${TEST_UUID}/opened`).set(BEARER).send(body).expect(201);
    expect(delivery.recordView).toHaveBeenCalledWith(
      TEST_UUID,
      TEST_USER.userId,
    );
    expect(delivery.recordClick).toHaveBeenCalledWith(
      TEST_UUID,
      TEST_USER.userId,
    );
  });
});
