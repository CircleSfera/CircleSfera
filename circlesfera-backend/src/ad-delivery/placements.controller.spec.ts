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
import { HiddenAdvertisersService } from './hidden-advertisers.service.js';
import { PlacementsController } from './placements.controller.js';

describe('PlacementsController', () => {
  let app: INestApplication;
  const delivery = {
    recordView: vi.fn().mockResolvedValue({ success: true }),
    recordClick: vi.fn().mockResolvedValue({ success: true }),
  };
  const hidden = {
    list: vi.fn().mockResolvedValue([]),
    hide: vi.fn().mockResolvedValue({ success: true }),
    show: vi.fn().mockResolvedValue({ success: true }),
  };
  const tell = (path: string) =>
    request(app.getHttpServer()).post(`/api/v1/placements/${path}`);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [PlacementsController],
      providers: [
        { provide: AdDeliveryService, useValue: delivery },
        { provide: HiddenAdvertisersService, useValue: hidden },
      ],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });
  afterAll(async () => {
    await app.close();
  });

  it('needs a session and the CSRF token, and a real id', async () => {
    await tell(`${TEST_UUID}/seen`).expect(401);
    const body = { placement: 'FEED' };
    await tell('not-an-id/seen').set(BEARER).send(body).expect(400);
    expect(isCsrfExempt(`/api/v1/placements/${TEST_UUID}/seen`)).toBe(false);
    expect(delivery.recordView).not.toHaveBeenCalled();
  });

  it('counts for the person of the session, whatever the request says', async () => {
    const body = { placement: 'FRAMES' };
    const forged = { ...body, userId: 'somebody-else' };
    await tell(`${TEST_UUID}/seen`).set(BEARER).send(forged).expect(400);
    await tell(`${TEST_UUID}/seen`).set(BEARER).send(body).expect(201);
    await tell(`${TEST_UUID}/opened`).set(BEARER).send(body).expect(201);
    expect(vi.mocked(delivery.recordView).mock.calls).toEqual([
      [TEST_UUID, TEST_USER.userId, 'FRAMES'],
    ]);
    expect(vi.mocked(delivery.recordClick).mock.calls).toEqual([
      [TEST_UUID, TEST_USER.userId, 'FRAMES'],
    ]);
  });

  it.each([[{}], [{ placement: 'CHAT' }]])(
    'refuses one that does not say where: %j',
    async (body) => {
      vi.clearAllMocks();
      for (const what of ['seen', 'opened']) {
        await tell(`${TEST_UUID}/${what}`).set(BEARER).send(body).expect(400);
      }
      expect(delivery.recordView).not.toHaveBeenCalled();
      expect(delivery.recordClick).not.toHaveBeenCalled();
    },
  );

  it('hides and shows again an advertiser for the person of the session', async () => {
    const ask = (method: 'get' | 'put' | 'delete', path: string) =>
      request(app.getHttpServer())[method](`/api/v1/placements/${path}`);
    const path = `hidden/${TEST_UUID}`;
    await ask('get', 'hidden').expect(401);
    await ask('put', path).expect(401);
    await ask('delete', path).expect(401);
    await ask('put', 'hidden/not-an-id').set(BEARER).expect(400);
    expect(hidden.hide).not.toHaveBeenCalled();

    await ask('get', 'hidden').set(BEARER).expect(200, []);
    await ask('put', path).set(BEARER).expect(200);
    await ask('delete', path).set(BEARER).expect(200);
    expect(hidden.list).toHaveBeenCalledWith(TEST_USER.userId);
    expect(hidden.hide).toHaveBeenCalledWith(TEST_USER.userId, TEST_UUID);
    expect(hidden.show).toHaveBeenCalledWith(TEST_USER.userId, TEST_UUID);
  });
});
