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
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../../common/testing/http-controller.js';
import { MEMBER_ALLOWED } from '../../team/member-allowed.decorator.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import {
  linkTriesPerMinute,
  SecondStepResetController,
} from './second-step-reset.controller.js';
import { SecondStepResetService } from './second-step-reset.service.js';

describe('SecondStepResetController', () => {
  let app: INestApplication;
  const resets = {
    ofLink: vi.fn(),
    confirm: vi.fn(),
    stopByLink: vi.fn(),
    stopFromSettings: vi.fn(),
  };
  const post = (path: string, body: object = {}) =>
    request(app.getHttpServer()).post(`/api/v1/2fa/reset/${path}`).send(body);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [SecondStepResetController],
      providers: [{ provide: SecondStepResetService, useValue: resets }],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens, confirms and stops by the link, without a session', async () => {
    resets.ofLink.mockResolvedValue({ state: 'UNCONFIRMED' });
    resets.confirm.mockResolvedValue({ state: 'WAITING' });

    const opened = await post('link', { token: 't' }).expect(200);
    const confirmed = await post('confirm', {
      token: 't',
      password: 'p',
    }).expect(200);
    const stopped = await post('stop-by-link', { token: 't' }).expect(200);

    expect([opened.body, confirmed.body, stopped.body]).toEqual([
      { state: 'UNCONFIRMED' },
      { state: 'WAITING' },
      { stopped: true },
    ]);
    expect(resets.ofLink).toHaveBeenCalledWith('t');
    expect(resets.confirm).toHaveBeenCalledWith('t', 'p');
    expect(resets.stopByLink).toHaveBeenCalledWith('t');
  });

  it.each([
    ['link', {}],
    ['link', { token: 'x'.repeat(129) }],
    ['confirm', { token: 't' }],
    ['confirm', { token: 't', password: '' }],
    ['stop-by-link', { token: 7 }],
  ])('refuses %s with %j', async (path, body) => {
    await post(path, body).expect(400);
    for (const called of Object.values(resets)) {
      expect(called).not.toHaveBeenCalled();
    }
  });

  it('stops the one of the session from the settings, and of nobody without one', async () => {
    await post('stop').expect(401);
    expect(resets.stopFromSettings).not.toHaveBeenCalled();

    await post('stop').set(BEARER).expect(200, { stopped: true });
    expect(resets.stopFromSettings.mock.calls).toEqual([[TEST_USER]]);
  });

  it('is closed to a session on a Profile of somebody else', () => {
    expect(
      Reflect.getMetadata(
        MEMBER_ALLOWED,
        SecondStepResetController.prototype.stop,
      ),
    ).toBeUndefined();
  });

  it('allows as many tries of a link a minute as that of a new password', () => {
    for (const route of ['link', 'confirm', 'stopByLink'] as const) {
      const method = SecondStepResetController.prototype[route];
      expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(
        linkTriesPerMinute(),
      );
      expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(60_000);
    }
    expect(linkTriesPerMinute({ NODE_ENV: 'production' })).toBe(5);
    expect(linkTriesPerMinute({ NODE_ENV: 'test' })).toBe(100);
  });
});
