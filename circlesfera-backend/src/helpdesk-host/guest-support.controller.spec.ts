import { ApiErrorCode } from '@circlesfera/shared';
import { BadRequestException, type INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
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
import { HelpdeskDataPort } from '../helpdesk/helpdesk-data.port.js';
import { GuestSupportController } from './guest-support.controller.js';

// Someone who cannot sign in asks for help. No session: the bot check, the
// throttling and the address stand in for it.
describe('GuestSupportController', () => {
  let app: INestApplication;
  const helpdesk = { openGuestTicket: vi.fn() };
  const turnstile = { assertValid: vi.fn() };

  const form = {
    email: '  Ana@Example.COM ',
    subject: 'I cannot sign in',
    message: 'I forgot which email my account uses.',
    category: 'ACCOUNT',
    locale: 'en',
    captchaToken: 'tok',
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [GuestSupportController],
      providers: [
        { provide: HelpdeskDataPort, useValue: helpdesk },
        { provide: TurnstileService, useValue: turnstile },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    helpdesk.openGuestTicket.mockResolvedValue({
      success: true,
      reference: 42,
    });
    turnstile.assertValid.mockResolvedValue(undefined);
  });

  const send = (body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/support/guest-tickets')
      .send(body);

  it('takes a request with no session after the bot check, with the address in lower case', async () => {
    const res = await send(form).expect(201);

    expect(res.body).toEqual({ success: true, reference: 42 });
    expect(turnstile.assertValid).toHaveBeenCalledWith(
      'tok',
      expect.anything(),
      null,
    );
    // The bot check and the address only: nothing else of the form, and no
    // account, reaches the Help Desk.
    expect(helpdesk.openGuestTicket).toHaveBeenCalledWith({
      email: 'ana@example.com',
      subject: form.subject,
      message: form.message,
      category: 'ACCOUNT',
      locale: 'en',
    });
  });

  it('refuses a request without a bot check, or with a failed one', async () => {
    turnstile.assertValid.mockRejectedValueOnce(
      new BadRequestException(ApiErrorCode.CAPTCHA_REQUIRED),
    );
    const missing = await send({ ...form, captchaToken: undefined }).expect(
      400,
    );
    expect(missing.body.message).toBe(ApiErrorCode.CAPTCHA_REQUIRED);

    turnstile.assertValid.mockRejectedValueOnce(
      new BadRequestException(ApiErrorCode.CAPTCHA_FAILED),
    );
    const failed = await send({ ...form, captchaToken: 'forged' }).expect(400);
    expect(failed.body.message).toBe(ApiErrorCode.CAPTCHA_FAILED);

    expect(helpdesk.openGuestTicket).not.toHaveBeenCalled();
  });

  it('refuses a request without an address, or with one that is not an address', async () => {
    for (const email of [undefined, '', 'not-an-address', 'ana@', 42]) {
      await send({ ...form, email }).expect(400);
    }
    expect(helpdesk.openGuestTicket).not.toHaveBeenCalled();
  });

  it('refuses an account named by the form, an empty message and an unknown language', async () => {
    for (const change of [
      { userId: 'user-of-someone-else' },
      { requesterRef: 'user-of-someone-else' },
      { message: '' },
      { subject: 'x'.repeat(101) },
      { locale: 'fr' },
      { category: 'BILLING' },
    ]) {
      await send({ ...form, ...change }).expect(400);
    }
    expect(helpdesk.openGuestTicket).not.toHaveBeenCalled();
  });

  // The column has no empty value: a null topic would fail the insert after
  // the bot check and the limit had already counted the request.
  it('refuses a null topic before the bot check, and takes a request with none', async () => {
    await send({ ...form, category: null }).expect(400);
    expect(turnstile.assertValid).not.toHaveBeenCalled();
    expect(helpdesk.openGuestTicket).not.toHaveBeenCalled();

    await send({ ...form, category: undefined }).expect(201);
    expect(helpdesk.openGuestTicket).toHaveBeenCalledWith(
      expect.objectContaining({ category: undefined }),
    );
  });

  it('is throttled harder than the rest of the API, and asks for no session', () => {
    const method = GuestSupportController.prototype.create;

    expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(1);
    expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(5000);
    expect(Reflect.getMetadata('THROTTLER:LIMITmedium', method)).toBe(5);
    expect(Reflect.getMetadata('THROTTLER:TTLmedium', method)).toBe(3_600_000);
    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toBeUndefined();
  });
});
