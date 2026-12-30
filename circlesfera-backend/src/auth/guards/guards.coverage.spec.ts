import { ApiErrorCode, ErrorCode } from '@circlesfera/shared';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../../common/errors/app.exception.js';
import { EmailVerifiedGuard } from './email-verified.guard.js';
import { IdentityVerifiedGuard } from './identity-verified.guard.js';
import { JwtOptionalGuard } from './jwt-optional.guard.js';

const contextFor = (user: unknown): ExecutionContext =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => undefined,
    getClass: () => undefined,
  }) as unknown as ExecutionContext;

describe('EmailVerifiedGuard', () => {
  const prisma = { signIn: { findFirst: vi.fn() } };
  const settings = { isEnabled: vi.fn() };
  const turnstile = { incrementEmailForbidden: vi.fn() };
  const guard = new EmailVerifiedGuard(
    prisma as never,
    settings as never,
    turnstile as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    settings.isEnabled.mockResolvedValue(true);
  });

  it('lets everyone through when email verification is not required', async () => {
    settings.isEnabled.mockResolvedValue(false);
    await expect(guard.canActivate(contextFor(undefined))).resolves.toBe(true);
    expect(prisma.signIn.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a request without a signed-in user', async () => {
    await expect(guard.canActivate(contextFor(undefined))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('lets a verified account through', async () => {
    prisma.signIn.findFirst.mockResolvedValue({ emailVerified: new Date() });
    await expect(
      guard.canActivate(contextFor({ userId: 'u-1' })),
    ).resolves.toBe(true);
  });

  it('asks for the sign-in of the Profile in use', async () => {
    prisma.signIn.findFirst.mockResolvedValue({ emailVerified: new Date() });

    await guard.canActivate(contextFor({ userId: 'u-1', profileId: 'p-2' }));

    expect(prisma.signIn.findFirst.mock.calls[0][0].where).toEqual({
      userId: 'u-1',
      profiles: { some: { id: 'p-2' } },
    });
  });

  it('refuses an unverified account and counts it', async () => {
    prisma.signIn.findFirst.mockResolvedValue({ emailVerified: null });

    const error = await guard
      .canActivate(contextFor({ userId: 'u-1' }))
      .catch((e) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse()).toEqual({
      message: ApiErrorCode.EMAIL_NOT_VERIFIED,
    });
    expect(turnstile.incrementEmailForbidden).toHaveBeenCalledTimes(1);
  });
});

describe('JwtOptionalGuard', () => {
  const guard = new JwtOptionalGuard();

  it('returns the user when authentication succeeded', () => {
    expect(guard.handleRequest(null, { userId: 'u-1' })).toEqual({
      userId: 'u-1',
    });
  });

  it('returns null instead of failing when there is no valid session', () => {
    expect(guard.handleRequest(new Error('expired'), { userId: 'u-1' })).toBe(
      null,
    );
    expect(guard.handleRequest(null, false)).toBeNull();
  });
});

describe('IdentityVerifiedGuard', () => {
  const prisma = { user: { findUnique: vi.fn() } };
  const guard = new IdentityVerifiedGuard(prisma as never);

  beforeEach(() => vi.clearAllMocks());

  it('refuses a request without a signed-in user', async () => {
    await expect(guard.canActivate(contextFor({}))).rejects.toMatchObject({
      status: 403,
      errorCode: 'UNAUTHORIZED',
      message: 'Debes iniciar sesión para realizar esta acción.',
    });
  });

  it('refuses an unknown or inactive account, each with a code the app says in the language of the person', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(
      guard.canActivate(contextFor({ userId: 'u-1' })),
    ).rejects.toMatchObject({
      status: 403,
      errorCode: 'USER_NOT_FOUND',
      message: 'Usuario no encontrado.',
    });

    prisma.user.findUnique.mockResolvedValueOnce({
      isActive: false,
      identityVerifiedAt: new Date(),
    });
    await expect(
      guard.canActivate(contextFor({ userId: 'u-1' })),
    ).rejects.toMatchObject({
      status: 403,
      errorCode: 'ACCOUNT_NOT_ACTIVE',
      message: 'Tu cuenta está suspendida o inactiva.',
    });
  });

  it('refuses an account without a verified identity with its own error code', async () => {
    prisma.user.findUnique.mockResolvedValue({
      isActive: true,
      identityVerifiedAt: null,
    });

    const refusal = await guard
      .canActivate(contextFor({ userId: 'u-1' }))
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(AppException);
    expect((refusal as AppException).getStatus()).toBe(403);
    // The code is what the app reads; the sentence is kept for app versions
    // from before the code existed.
    expect((refusal as AppException).getResponse()).toMatchObject({
      errorCode: ErrorCode.IDENTITY_VERIFICATION_REQUIRED,
      message:
        'Debes verificar tu identidad primero para poder comprar o cobrar.',
    });
  });

  it('lets an active, verified account through', async () => {
    prisma.user.findUnique.mockResolvedValue({
      isActive: true,
      identityVerifiedAt: new Date(),
    });
    await expect(
      guard.canActivate(contextFor({ userId: 'u-1' })),
    ).resolves.toBe(true);
  });
});
