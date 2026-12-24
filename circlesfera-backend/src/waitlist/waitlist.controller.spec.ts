import { BadRequestException, type INestApplication } from '@nestjs/common';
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
import { TurnstileService } from '../abuse/turnstile.service.js';
import { createControllerApp } from '../common/testing/http-controller.js';
import { WaitlistController } from './waitlist.controller.js';
import { WaitlistService } from './waitlist.service.js';

describe('WaitlistController', () => {
  let app: INestApplication;
  const waitlist = { join: vi.fn() };
  const turnstile = { assertValid: vi.fn() };
  const send = (body: object) =>
    request(app.getHttpServer()).post('/api/v1/waitlist').send(body);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [WaitlistController],
      providers: [
        { provide: WaitlistService, useValue: waitlist },
        { provide: TurnstileService, useValue: turnstile },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('puts the email on the list in its one form, with the language', async () => {
    const res = await send({
      email: '  Ana@Example.com ',
      locale: 'es',
      captchaToken: 'token-1',
    }).expect(204);

    expect(res.body).toEqual({});
    expect(turnstile.assertValid.mock.calls[0][0]).toBe('token-1');
    expect(waitlist.join).toHaveBeenCalledWith('ana@example.com', 'es');
  });

  it('puts nobody on the list without the bot check', async () => {
    turnstile.assertValid.mockRejectedValue(
      new BadRequestException('CAPTCHA_REQUIRED'),
    );
    await send({ email: 'ana@example.com' }).expect(400);
    expect(waitlist.join).not.toHaveBeenCalled();
  });

  it.each([
    ['no email', {}],
    ['something that is not an email', { email: 'ana' }],
    ['a language the app is not in', { email: 'a@example.com', locale: 'fr' }],
    ['a field of the team', { email: 'a@example.com', status: 'REGISTERED' }],
  ])('refuses %s', async (_what, body) => {
    await send(body).expect(400);
    expect(waitlist.join).not.toHaveBeenCalled();
  });
});
