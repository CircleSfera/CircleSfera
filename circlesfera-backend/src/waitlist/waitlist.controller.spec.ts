import { BadRequestException, type INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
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
import { WaitlistLeave } from '../email/waitlist-leave.js';
import { WaitlistController } from './waitlist.controller.js';
import { WaitlistService } from './waitlist.service.js';
import { WaitlistInviter } from './waitlist-inviter.service.js';

describe('WaitlistController', () => {
  let app: INestApplication;
  const waitlist = {
    join: vi.fn(),
    leave: vi.fn(),
    invitedEmail: vi.fn(),
  };
  const inviter = { tellNow: vi.fn() };
  const turnstile = { assertValid: vi.fn() };
  const tokens = new WaitlistLeave({
    get: () => 'a-long-server-secret',
  } as unknown as ConfigService);
  const send = (body: object) =>
    request(app.getHttpServer()).post('/api/v1/waitlist').send(body);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [WaitlistController],
      providers: [
        { provide: WaitlistService, useValue: waitlist },
        { provide: WaitlistInviter, useValue: inviter },
        { provide: TurnstileService, useValue: turnstile },
        { provide: WaitlistLeave, useValue: tokens },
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

  it('answers the same, and without waiting, whether or not the person is written to', async () => {
    const ana = { id: 'w-1', email: 'ana@example.com', locale: 'es' };
    waitlist.join.mockResolvedValueOnce(ana);
    // An email that is still being sent.
    inviter.tellNow.mockReturnValueOnce(new Promise(() => undefined));
    const told = await send({ email: 'ana@example.com' }).expect(204);
    expect(inviter.tellNow).toHaveBeenCalledExactlyOnceWith(ana);

    waitlist.join.mockResolvedValueOnce(null);
    const gone = await send({ email: 'eva@example.com' }).expect(204);
    expect(inviter.tellNow).toHaveBeenCalledTimes(1);
    expect(gone.text).toBe(told.text);
  });

  it('leaves with the token of the link, from its page or in one click of the mail client', async () => {
    const token = tokens.tokenFor('w-1');
    const leave = '/api/v1/waitlist/leave';
    await request(app.getHttpServer()).post(leave).send({ token }).expect(204);
    await request(app.getHttpServer())
      .post(`${leave}?token=${encodeURIComponent(token)}`)
      .type('form')
      .send('List-Unsubscribe=One-Click')
      .expect(204);
    expect(waitlist.leave.mock.calls).toEqual([['w-1'], ['w-1']]);
  });

  it('takes nobody off with a token that is not genuine', async () => {
    const leave = '/api/v1/waitlist/leave';
    const [, signature] = tokens.tokenFor('w-1').split('.');
    const forged = `${Buffer.from('w-2').toString('base64url')}.${signature}`;
    await request(app.getHttpServer())
      .post(leave)
      .send({ token: forged })
      .expect(400);
    await request(app.getHttpServer()).post(leave).expect(400);
    expect(waitlist.leave).not.toHaveBeenCalled();
  });

  it('tells the address of a link to whoever holds it, and nothing of one that is over', async () => {
    const ask = (body: object) =>
      request(app.getHttpServer())
        .post('/api/v1/waitlist/invitation')
        .send(body);
    waitlist.invitedEmail.mockResolvedValueOnce('ana@example.com');
    const res = await ask({ token: 'genuine' }).expect(200);
    expect(res.body).toEqual({ email: 'ana@example.com' });
    expect(waitlist.invitedEmail).toHaveBeenCalledWith('genuine');

    waitlist.invitedEmail.mockResolvedValueOnce(null);
    await ask({ token: 'over' }).expect(400);
    await ask({}).expect(400);
    await ask({ token: 'x'.repeat(257) }).expect(400);
    expect(waitlist.invitedEmail).toHaveBeenCalledTimes(2);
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
