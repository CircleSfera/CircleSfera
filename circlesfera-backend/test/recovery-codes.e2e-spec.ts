import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { generateSecret, generateSync } from 'otplib';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AuthService } from '../src/auth/auth.service.js';
import { hashPassword } from '../src/auth/password.util.js';
import { takeRecoveryCodeOnce } from '../src/auth/two-factor/recovery-codes.js';
import { TwoFactorService } from '../src/auth/two-factor/two-factor.service.js';
import { TwoFactorTries } from '../src/auth/two-factor/two-factor-tries.js';
import { CryptoService } from '../src/common/services/crypto.service.js';
import { FakeRedis } from '../src/common/testing/fake-redis.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

const PASSWORD = 'Password123!';
const NOT_TAKEN = { errorCode: 'TWO_FACTOR_CODE_INVALID' };

// The recovery codes of a sign-in against the real database: each is good
// once, for its own sign-in, and only until new ones are made or the second
// step is turned off, whatever arrives at the same time. A mocked database
// cannot see two writes meet.
describe('Recovery codes of a sign-in (e2e)', () => {
  const id = uniqueSuffix();
  const email = `recovery_${id}@example.com`;
  const otherEmail = `recovery_other_${id}@example.com`;
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const settings: Record<string, string> = {
    ENCRYPTION_KEY: 'recovery-codes-spec-32-characters!!',
    JWT_SECRET: 'recovery-codes-spec-access',
    JWT_REFRESH_SECRET: 'recovery-codes-spec-refresh',
  };
  const config = {
    get: (key: string) => settings[key],
    getOrThrow: (key: string) => settings[key],
  } as unknown as ConfigService;
  const crypto = new CryptoService(config);
  const notices = {
    sendRecoveryCodeUsedEmail: vi.fn().mockResolvedValue(undefined),
    sendRecoveryCodesMadeEmail: vi.fn().mockResolvedValue(undefined),
  };
  const tries = new TwoFactorTries(new FakeRedis() as never);
  const twoFactor = new TwoFactorService(
    prisma,
    config,
    crypto,
    notices as never,
    tries,
    {
      ofSignIn: vi.fn().mockResolvedValue(null),
      stopAsTurnedOn: vi.fn(),
    } as never,
    { tellChanged: vi.fn() } as never,
  );
  const auth = new AuthService(
    prisma,
    new JwtService({}),
    config,
    notices as never,
    {} as never,
    {} as never,
    {} as never,
    { assertValid: vi.fn() } as never,
    { recordLogin: vi.fn() } as never,
    {} as never,
    crypto,
    {} as never,
    {} as never,
    {} as never,
    tries,
    { tellNewDevice: vi.fn() } as never,
  );

  let userId = '';
  let signInId = '';
  let otherSignInId = '';
  let secret: string;

  // A code of the app that was not used yet: the step of the last one is
  // forgotten.
  const appCode = async (of = signInId) => {
    await prisma.signIn.update({
      where: { id: of },
      data: { twoFactorLastTimeStep: null },
    });
    return generateSync({ secret });
  };
  // An open session of a sign-in: a closed one does not turn it on.
  const sessionOf = async (of: string) => {
    const familyId = `recovery-session-${of}`;
    await prisma.refreshToken.upsert({
      where: { token: familyId },
      create: {
        token: familyId,
        userId,
        signInId: of,
        familyId,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      update: {},
    });
    return { userId, signInId: of, sessionId: familyId };
  };
  const turnOn = async (of = signInId) => {
    await prisma.signIn.update({
      where: { id: of },
      data: {
        isTwoFactorEnabled: false,
        twoFactorSecret: crypto.encrypt(secret),
      },
    });
    return twoFactor.turnOnTwoFactorAuthentication(
      await sessionOf(of),
      await appCode(of),
    );
  };
  const signIn = (recoveryCode: string, identifier = email) =>
    auth.login({ identifier, password: PASSWORD, recoveryCode });
  const turnOff = (recoveryCode: string) =>
    twoFactor.turnOffTwoFactorAuthentication(
      userId,
      { recoveryCode },
      signInId,
    );
  const outcomes = async (tries: Promise<unknown>[]) => {
    const settled = await Promise.allSettled(tries);
    for (const one of settled) {
      if (one.status === 'rejected') {
        expect(one.reason).toMatchObject(NOT_TAKEN);
      }
    }
    return settled.filter((one) => one.status === 'fulfilled').length;
  };

  beforeAll(async () => {
    const password = await hashPassword(PASSWORD);
    const user = await prisma.user.create({
      data: {
        email,
        dateOfBirth: new Date('1990-01-15'),
        signIns: {
          create: [
            { email, password, createdAt: new Date('2026-01-01') },
            { email: otherEmail, password, createdAt: new Date('2026-01-02') },
          ],
        },
      },
      select: {
        id: true,
        signIns: { orderBy: { createdAt: 'asc' }, select: { id: true } },
      },
    });
    userId = user.id;
    [signInId, otherSignInId] = user.signIns.map((of) => of.id);
  });

  beforeEach(() => {
    secret = generateSecret();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    // By its address, known even when the account could not be made.
    try {
      await prisma.user.deleteMany({ where: { email } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('are ten when it is turned on, and the database holds none that can be read', async () => {
    const codes = await turnOn();

    expect(new Set(codes).size).toBe(10);
    const kept = await prisma.$queryRaw<{ row: string }[]>`
      SELECT row_to_json(r)::text AS row FROM recovery_codes r
      WHERE "signInId" = ${signInId}`;
    expect(kept).toHaveLength(10);
    for (const code of codes) {
      expect(JSON.stringify(kept)).not.toContain(code);
      expect(JSON.stringify(kept)).not.toContain(code.replace('-', ''));
    }
    await expect(twoFactor.status(userId, signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: true,
      recoveryCodesLeft: 10,
    });
  });

  it('open a session once each, however they are written, and leave the second step on', async () => {
    const [code] = await turnOn();

    await expect(
      signIn(` ${code.toUpperCase().replace('-', ' ')} `),
    ).resolves.toHaveProperty('accessToken');
    await expect(signIn(code)).rejects.toMatchObject(NOT_TAKEN);

    await expect(twoFactor.status(userId, signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: true,
      recoveryCodesLeft: 9,
    });
    expect(notices.sendRecoveryCodeUsedEmail.mock.calls).toEqual([
      [email, 'es', 9],
    ]);
  });

  it('open one session only when the same one is sent several times at once', async () => {
    const codes = await turnOn();

    for (const code of codes.slice(0, 5)) {
      expect(await outcomes([1, 2, 3, 4].map(() => signIn(code)))).toBe(1);
    }
    expect(notices.sendRecoveryCodeUsedEmail).toHaveBeenCalledTimes(5);
  });

  it('are good for their own sign-in only, and stay good for it', async () => {
    const [code] = await turnOn();
    await turnOn(otherSignInId);

    await expect(signIn(code, otherEmail)).rejects.toMatchObject(NOT_TAKEN);
    await expect(signIn(code)).resolves.toHaveProperty('accessToken');
  });

  it('stop working when new ones are made, used or not', async () => {
    const [used, unused] = await turnOn();
    await signIn(used);

    const made = await twoFactor.makeRecoveryCodes(
      userId,
      await appCode(),
      signInId,
    );

    await expect(signIn(used)).rejects.toMatchObject(NOT_TAKEN);
    await expect(signIn(unused)).rejects.toMatchObject(NOT_TAKEN);
    await expect(signIn(made[0])).resolves.toHaveProperty('accessToken');
    await expect(twoFactor.status(userId, signInId)).resolves.toMatchObject({
      recoveryCodesLeft: 9,
    });
  });

  it('stop working when the second step is turned on, even if they were still there', async () => {
    const [before] = await turnOn();

    // It is off with its codes left behind, and turned on again.
    const now = await turnOn();

    await expect(signIn(before)).rejects.toMatchObject(NOT_TAKEN);
    await expect(signIn(now[0])).resolves.toHaveProperty('accessToken');
    await expect(
      prisma.recoveryCode.count({ where: { signInId } }),
    ).resolves.toBe(10);
  });

  it('are handed out once when it is turned on twice at once, and stay as handed out', async () => {
    for (let round = 0; round < 10; round++) {
      await prisma.signIn.update({
        where: { id: signInId },
        data: {
          isTwoFactorEnabled: false,
          twoFactorSecret: crypto.encrypt(secret),
        },
      });
      // Two codes, both right: the first one taken does not refuse the other.
      const codes = [
        await appCode(),
        generateSync({ secret, epoch: Date.now() / 1000 + 30 }),
      ];

      const session = await sessionOf(signInId);
      const answers = await Promise.allSettled(
        codes.map((code) =>
          twoFactor.turnOnTwoFactorAuthentication(session, code),
        ),
      );

      const handed = answers.flatMap((answer) =>
        answer.status === 'fulfilled' ? [answer.value] : [],
      );
      expect(handed).toHaveLength(1);
      expect(
        answers.find((answer) => answer.status === 'rejected')?.reason,
      ).toMatchObject({ status: 409, errorCode: 'TWO_FACTOR_ALREADY_ON' });
      await expect(signIn(handed[0][0])).resolves.toHaveProperty('accessToken');
    }
  });

  it('stay as they were when the code of the app is not taken', async () => {
    const [code] = await turnOn();

    // The one that turned it on was used already.
    await expect(
      twoFactor.makeRecoveryCodes(userId, generateSync({ secret }), signInId),
    ).rejects.toMatchObject(NOT_TAKEN);

    await expect(signIn(code)).resolves.toHaveProperty('accessToken');
  });

  it('leave one set of ten when two are made at once', async () => {
    await turnOn();
    const now = await appCode();
    const next = generateSync({ secret, epoch: Date.now() / 1000 + 30 });

    const sets = await Promise.allSettled(
      [now, next].map((code) =>
        twoFactor.makeRecoveryCodes(userId, code, signInId),
      ),
    );

    // The later step always enters; the earlier one, only if it came first.
    expect(sets[1].status).toBe('fulfilled');
    await expect(
      prisma.recoveryCode.count({ where: { signInId } }),
    ).resolves.toBe(10);
  });

  it('turn the second step off, once, and all go with it', async () => {
    const [code, another] = await turnOn();

    await expect(turnOff(code)).resolves.toBeUndefined();

    await expect(
      prisma.signIn.findUniqueOrThrow({
        where: { id: signInId },
        select: {
          isTwoFactorEnabled: true,
          twoFactorSecret: true,
          _count: { select: { recoveryCodes: true } },
        },
      }),
    ).resolves.toEqual({
      isTwoFactorEnabled: false,
      twoFactorSecret: null,
      _count: { recoveryCodes: 0 },
    });
    expect(notices.sendRecoveryCodeUsedEmail.mock.calls).toEqual([
      [email, 'es', null],
    ]);

    // Turned on again, those of before are not good for it.
    await turnOn();
    await expect(turnOff(another)).rejects.toMatchObject(NOT_TAKEN);
  });

  it('leave the second step on, with its secret, when the one given is not good', async () => {
    const [used] = await turnOn();
    await signIn(used);
    const other = await turnOn(otherSignInId);

    for (const code of [used, other[0], 'abcde-23456', '']) {
      await expect(turnOff(code)).rejects.toMatchObject(NOT_TAKEN);
    }

    const { twoFactorSecret, isTwoFactorEnabled } =
      await prisma.signIn.findUniqueOrThrow({
        where: { id: signInId },
        select: { twoFactorSecret: true, isTwoFactorEnabled: true },
      });
    expect(isTwoFactorEnabled).toBe(true);
    expect(crypto.decrypt(twoFactorSecret ?? '')).toBe(secret);
  });

  it('serve one of the two when the same one signs in and turns it off at once', async () => {
    for (let round = 0; round < 15; round++) {
      const [code] = await turnOn();

      // The step of the sign-in that takes the code, without the check of
      // the password before it, which would always make it come last.
      const served = await Promise.all([
        takeRecoveryCodeOnce(prisma, crypto, signInId, code),
        turnOff(code).then(
          () => true,
          (error) => {
            expect(error).toMatchObject(NOT_TAKEN);
            return false;
          },
        ),
      ]);

      expect(served.filter(Boolean)).toHaveLength(1);
      expect(
        (await twoFactor.status(userId, signInId)).isTwoFactorEnabled,
      ).toBe(served[0]);
    }
  });

  it('go when it is turned off with a code of the app', async () => {
    await turnOn();

    await twoFactor.turnOffTwoFactorAuthentication(
      userId,
      { code: await appCode() },
      signInId,
    );

    await expect(
      prisma.recoveryCode.count({ where: { signInId } }),
    ).resolves.toBe(0);
  });

  it('go with their sign-in when it is erased', async () => {
    await turnOn(otherSignInId);

    await prisma.signIn.delete({ where: { id: otherSignInId } });

    await expect(
      prisma.recoveryCode.count({ where: { signInId: otherSignInId } }),
    ).resolves.toBe(0);
  });
});
