import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import { hashPassword } from './password.util.js';

const PASSWORD = 'Password123!';
const UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/143.0.0.0 Safari/537.36';

// Who came in from a device the account had not been used from is told to the
// email of the sign-in used, whichever way they came in.
describe('AuthService: signing in from a new device', () => {
  let service: AuthService;
  let password: string;
  const user = {
    id: 'u-1',
    email: 'account@example.com',
    isActive: true,
    locale: 'es',
  };
  const prisma = {
    $transaction: vi.fn((run: (tx: unknown) => unknown) => run(prisma)),
    signIn: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    profile: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    refreshToken: { create: vi.fn() },
    secondStepReset: { updateMany: vi.fn() },
  };
  const notices = { tellNewDevice: vi.fn() };
  const deviceSignals = { recordLogin: vi.fn() };
  const meta = { ip: '203.0.113.9', userAgent: UA };

  const ways = {
    'a password': () =>
      service.login(
        { identifier: 'own@example.com', password: PASSWORD, visitorId: 'v-1' },
        meta,
      ),
    'a passkey': () =>
      service.loginById('u-1', { ...meta, visitorId: 'v-1' }, 'sign-in-1'),
  };
  const everyWay = Object.entries(ways);

  beforeEach(async () => {
    vi.clearAllMocks();
    password ??= await hashPassword(PASSWORD);
    const signIn = {
      id: 'sign-in-1',
      userId: 'u-1',
      email: 'own@example.com',
      password,
      passwordResetRequiredAt: null,
      isTwoFactorEnabled: false,
      twoFactorSecret: null,
      user,
    };
    prisma.signIn.findFirst.mockResolvedValue(signIn);
    prisma.signIn.findUnique.mockResolvedValue(signIn);
    prisma.signIn.findMany.mockResolvedValue([signIn]);
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.profile.findMany.mockResolvedValue([]);
    prisma.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
    deviceSignals.recordLogin.mockResolvedValue(true);
    service = new AuthService(
      prisma as never,
      { sign: () => 'a-token' } as never,
      { getOrThrow: () => 'a-secret' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { assertValid: vi.fn() } as never,
      deviceSignals as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      notices as never,
    );
  });

  it.each(everyWay)(
    'tells the email of the sign-in used, with %s',
    async (_, comeIn) => {
      await expect(comeIn()).resolves.toMatchObject({ accessToken: 'a-token' });

      expect(deviceSignals.recordLogin.mock.calls).toEqual([
        ['u-1', { ...meta, visitorId: 'v-1' }],
      ]);
      const [[signIn, ...rest], ...others] = notices.tellNewDevice.mock.calls;
      expect(signIn).toMatchObject({
        id: 'sign-in-1',
        email: 'own@example.com',
      });
      expect(rest).toEqual(['es', UA]);
      expect(others).toEqual([]);
    },
  );

  it('tells the first sign-in of the account when the passkey names none', async () => {
    await service.loginById('u-1');

    expect(prisma.signIn.findFirst).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, email: true },
    });
    expect(notices.tellNewDevice).toHaveBeenCalledTimes(1);
  });

  it.each(everyWay)(
    'tells nobody of a device it knows, with %s',
    async (_, comeIn) => {
      deviceSignals.recordLogin.mockResolvedValue(false);

      await comeIn();

      expect(notices.tellNewDevice).not.toHaveBeenCalled();
    },
  );

  it('remembers no device and opens no session with a passkey when who to tell cannot be read', async () => {
    // Only that read asks for the email: the one that opens the session goes on.
    prisma.signIn.findFirst.mockImplementation(
      async ({ select }: { select?: { email?: boolean } }) => {
        if (select?.email) throw new Error('database down');
        return { id: 'sign-in-1' };
      },
    );

    await expect(ways['a passkey']()).rejects.toThrow('database down');

    expect(deviceSignals.recordLogin).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('tells nobody when the session is not opened', async () => {
    await expect(
      service.login(
        { identifier: 'own@example.com', password: 'AnotherPassword1!' },
        meta,
      ),
    ).rejects.toMatchObject({ errorCode: 'SIGN_IN_REFUSED' });

    expect(deviceSignals.recordLogin).not.toHaveBeenCalled();
    expect(notices.tellNewDevice).not.toHaveBeenCalled();
  });
});
