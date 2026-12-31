import { ErrorCode } from '@circlesfera/shared';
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
import { AppException } from '../../common/errors/app.exception.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../../common/testing/http-controller.js';
import { MEMBER_ALLOWED } from '../../team/member-allowed.decorator.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import { SignInProofs } from '../sign-ins/sign-in-proofs.js';
import {
  codeTriesPerMinute,
  TwoFactorController,
} from './two-factor.controller.js';
import { TwoFactorService } from './two-factor.service.js';

describe('TwoFactorController', () => {
  const caller = expect.objectContaining({
    userId: TEST_USER.userId,
    signInId: TEST_USER.signInId,
  });
  let app: INestApplication;

  const mockService = {
    generateTwoFactorAuthenticationSecret: vi.fn(),
    generateQrCodeDataURL: vi.fn(),
    turnOnTwoFactorAuthentication: vi.fn(),
    turnOffTwoFactorAuthentication: vi.fn(),
    makeRecoveryCodes: vi.fn(),
    status: vi.fn(),
  };

  const proven = { id: 'sign-in-1', password: 'hash' };
  const proofs = {
    assert: vi.fn(async () => proven),
    assertStill: vi.fn(async () => undefined),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [TwoFactorController],
      providers: [
        { provide: TwoFactorService, useValue: mockService },
        { provide: SignInProofs, useValue: proofs },
      ],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects generate without a session', async () => {
    await request(app.getHttpServer()).post('/api/v1/2fa/generate').expect(401);
    expect(
      mockService.generateTwoFactorAuthenticationSecret,
    ).not.toHaveBeenCalled();
  });

  it('makes no secret for someone who does not prove who they are', async () => {
    proofs.assert.mockRejectedValueOnce(
      AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID),
    );

    const res = await request(app.getHttpServer())
      .post('/api/v1/2fa/generate')
      .set(BEARER)
      .send({ currentPassword: 'wrong' })
      .expect(400);

    expect(res.body.errorCode).toBe('SIGN_IN_PROOF_INVALID');
    expect(
      mockService.generateTwoFactorAuthenticationSecret,
    ).not.toHaveBeenCalled();
  });

  it('generates a QR payload for the caller userId and email', async () => {
    mockService.generateTwoFactorAuthenticationSecret.mockResolvedValue({
      otpauthUrl: 'otpauth://test',
    });
    mockService.generateQrCodeDataURL.mockResolvedValue(
      'data:image/png;base64,test',
    );

    const res = await request(app.getHttpServer())
      .post('/api/v1/2fa/generate')
      .set(BEARER)
      .send({ currentPassword: 'right' })
      .expect(201);

    expect(res.body).toEqual({
      qrCodeDataUrl: 'data:image/png;base64,test',
    });
    expect(
      mockService.generateTwoFactorAuthenticationSecret,
    ).toHaveBeenCalledWith(caller, TEST_USER.email, expect.any(Function));
    expect(proofs.assert).toHaveBeenCalledWith(caller, {
      currentPassword: 'right',
    });
    // Where it is written, it is looked at again.
    const [, , assertProven] =
      mockService.generateTwoFactorAuthenticationSecret.mock.calls[0];
    await assertProven('tx');
    expect(proofs.assertStill).toHaveBeenCalledWith('tx', proven);
    expect(mockService.generateQrCodeDataURL).toHaveBeenCalledWith(
      'otpauth://test',
    );
  });

  it('rejects turn-on with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/2fa/turn-on')
      .set(BEARER)
      .send({
        twoFactorAuthenticationCode: '123456',
        userId: 'other-user',
      })
      .expect(400);

    expect(mockService.turnOnTwoFactorAuthentication).not.toHaveBeenCalled();
  });

  it('turns 2FA on as the caller userId and unwraps the code', async () => {
    mockService.turnOnTwoFactorAuthentication.mockResolvedValue([
      'abcde-23456',
    ]);

    const res = await request(app.getHttpServer())
      .post('/api/v1/2fa/turn-on')
      .set(BEARER)
      .send({ twoFactorAuthenticationCode: '123456' })
      .expect(200);

    expect(res.body).toEqual({
      message: '2FA has been turned on successfully',
      recoveryCodes: ['abcde-23456'],
    });
    expect(mockService.turnOnTwoFactorAuthentication).toHaveBeenCalledWith(
      caller,
      '123456',
    );
  });

  it('turns 2FA off as the caller userId and unwraps the code', async () => {
    mockService.turnOffTwoFactorAuthentication.mockResolvedValue(undefined);

    const res = await request(app.getHttpServer())
      .post('/api/v1/2fa/turn-off')
      .set(BEARER)
      .send({ twoFactorAuthenticationCode: '123456' })
      .expect(200);

    expect(res.body).toEqual({
      message: '2FA has been turned off successfully',
    });
    expect(mockService.turnOffTwoFactorAuthentication).toHaveBeenCalledWith(
      TEST_USER.userId,
      { code: '123456' },
      TEST_USER.signInId,
    );
  });

  it('turns 2FA off with a recovery code, however it is written', async () => {
    mockService.turnOffTwoFactorAuthentication.mockResolvedValue(undefined);

    await request(app.getHttpServer())
      .post('/api/v1/2fa/turn-off')
      .set(BEARER)
      .send({ recoveryCode: 'ABCDE 23456' })
      .expect(200);

    expect(mockService.turnOffTwoFactorAuthentication).toHaveBeenCalledWith(
      TEST_USER.userId,
      { recoveryCode: 'ABCDE 23456' },
      TEST_USER.signInId,
    );
  });

  it.each([
    ['longer than any code', { recoveryCode: 'a'.repeat(65) }],
    ['not a text', { recoveryCode: { in: [] } }],
    ['an app code not a text', { twoFactorAuthenticationCode: 123456 }],
  ])('rejects turn-off with one %s', async (_, body) => {
    await request(app.getHttpServer())
      .post('/api/v1/2fa/turn-off')
      .set(BEARER)
      .send(body)
      .expect(400);

    expect(mockService.turnOffTwoFactorAuthentication).not.toHaveBeenCalled();
  });

  it('makes new recovery codes as the caller, given a code of the app', async () => {
    mockService.makeRecoveryCodes.mockResolvedValue(['abcde-23456']);

    const res = await request(app.getHttpServer())
      .post('/api/v1/2fa/recovery-codes')
      .set(BEARER)
      .send({ twoFactorAuthenticationCode: '123456' })
      .expect(200);

    expect(res.body).toEqual({ recoveryCodes: ['abcde-23456'] });
    expect(mockService.makeRecoveryCodes).toHaveBeenCalledWith(
      TEST_USER.userId,
      '123456',
      TEST_USER.signInId,
    );
  });

  it('makes no recovery codes given another recovery code', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/2fa/recovery-codes')
      .set(BEARER)
      .send({ recoveryCode: 'abcde-23456' })
      .expect(400);

    expect(mockService.makeRecoveryCodes).not.toHaveBeenCalled();
  });

  it('says whether it is on and how many recovery codes are left', async () => {
    mockService.status.mockResolvedValue({
      isTwoFactorEnabled: true,
      recoveryCodesLeft: 8,
    });

    const res = await request(app.getHttpServer())
      .get('/api/v1/2fa')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual({
      isTwoFactorEnabled: true,
      recoveryCodesLeft: 8,
    });
    expect(mockService.status).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.signInId,
    );
  });

  it('asks for a session to read it and to make recovery codes, never one of a team member', async () => {
    await request(app.getHttpServer()).get('/api/v1/2fa').expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/2fa/recovery-codes')
      .send({ twoFactorAuthenticationCode: '123456' })
      .expect(401);
    for (const route of ['status', 'makeRecoveryCodes'] as const) {
      expect(
        Reflect.getMetadata(
          MEMBER_ALLOWED,
          TwoFactorController.prototype[route],
        ),
      ).toBeUndefined();
    }
  });

  it('allows as many codes a minute as signing in, to turn it on or off or to make new ones', () => {
    for (const route of [
      'generate',
      'turnOn',
      'turnOff',
      'makeRecoveryCodes',
    ] as const) {
      const method = TwoFactorController.prototype[route];
      expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(
        codeTriesPerMinute(),
      );
      expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(60_000);
    }
    expect(codeTriesPerMinute({ NODE_ENV: 'production' })).toBe(30);
    expect(codeTriesPerMinute({ NODE_ENV: 'test' })).toBe(1000);
    expect(
      codeTriesPerMinute({ NODE_ENV: 'production', THROTTLE_AUTH_LIMIT: '7' }),
    ).toBe(7);
  });
});
