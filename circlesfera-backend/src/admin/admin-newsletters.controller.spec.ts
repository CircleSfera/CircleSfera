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
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  BEARER,
  createControllerApp,
  TEST_ADMIN,
} from '../common/testing/http-controller.js';
import { AdminNewslettersController } from './admin-newsletters.controller.js';
import { AdminNewslettersService } from './admin-newsletters.service.js';

const ID = '3f0c1a52-8f5e-4c1b-9d57-0f2f4b7f6a11';
const message = { subject: 'Hello', title: 'Hi', content: 'Body' };

describe('AdminNewslettersController', () => {
  let app: INestApplication;
  const service = {
    start: vi.fn(),
    stop: vi.fn(),
    countRecipients: vi.fn(),
    sendTest: vi.fn(),
    list: vi.fn(),
  };
  const at = (path = '') => `/api/v1/admin/broadcast${path}`;

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminNewslettersController],
      providers: [{ provide: AdminNewslettersService, useValue: service }],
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
    for (const act of Object.values(service)) act.mockResolvedValue({});
  });

  it('starts, stops and tries one as who asks', async () => {
    const http = request(app.getHttpServer());
    const dto = { ...message, id: ID, locale: 'es', plan: 'free' };
    await http.post(at()).set(ADMIN_BEARER).send(dto).expect(201);
    await http
      .post(at(`/${ID}/stop`))
      .set(ADMIN_BEARER)
      .expect(200);
    await http.post(at('/test')).set(ADMIN_BEARER).send(message).expect(201);

    const { adminId } = TEST_ADMIN;
    expect(service.start).toHaveBeenCalledWith(adminId, dto);
    expect(service.stop).toHaveBeenCalledWith(adminId, ID);
    expect(service.sendTest).toHaveBeenCalledWith(adminId, message);
  });

  it('counts the people of an audience and lists the newsletters', async () => {
    const http = request(app.getHttpServer());
    const audience = { locale: 'es', plan: 'paying' };
    await http
      .get(at('/recipients'))
      .query(audience)
      .set(ADMIN_BEARER)
      .expect(200);
    await http
      .get(at('/history'))
      .query({ page: 2, limit: 5 })
      .set(ADMIN_BEARER)
      .expect(200);

    expect(service.countRecipients).toHaveBeenCalledWith(audience);
    expect(service.list).toHaveBeenCalledWith(2, 5);
  });

  it('refuses what is not a newsletter', async () => {
    const http = request(app.getHttpServer());
    const post = (path: string, body: object) =>
      http.post(at(path)).set(ADMIN_BEARER).send(body).expect(400);
    await post('', { ...message, extra: 'nope' });
    await post('', { ...message, plan: 'vip' });
    await post('', { ...message, id: 'mine' });
    await post('/test', { subject: 'Hello' });
    await post('/mine/stop', {});
    await http
      .get(at('/recipients'))
      .query({ locale: 'fr' })
      .set(ADMIN_BEARER)
      .expect(400);

    for (const act of Object.values(service)) expect(act).not.toBeCalled();
  });

  it('is not for a session of the app, nor for nobody', async () => {
    const http = request(app.getHttpServer());
    for (const who of [{}, BEARER]) {
      await http.post(at()).set(who).send(message).expect(401);
      await http
        .post(at(`/${ID}/stop`))
        .set(who)
        .expect(401);
      await http.post(at('/test')).set(who).send(message).expect(401);
      await http.get(at('/recipients')).set(who).expect(401);
      await http.get(at('/history')).set(who).expect(401);
    }
    for (const act of Object.values(service)) expect(act).not.toBeCalled();
  });
});
