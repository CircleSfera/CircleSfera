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
  onTestFinished,
  vi,
} from 'vitest';
import { adminUserServices } from '../src/admin/testing/admin-user-services.js';
import { PasskeyService } from '../src/auth/passkey/passkey.service.js';
import { hashPassword } from '../src/auth/password.util.js';
import { PasswordChangeLimit } from '../src/auth/password-change-limit.js';
import { SignInProofs } from '../src/auth/sign-ins/sign-in-proofs.js';
import { SignInsService } from '../src/auth/sign-ins/sign-ins.service.js';
import { authServices } from '../src/auth/testing/auth-services.js';
import { SecondStepResetService } from '../src/auth/two-factor/second-step-reset.service.js';
import { SecondStepResetDueService } from '../src/auth/two-factor/second-step-reset-due.service.js';
import {
  holdSignIn,
  stopReset,
  stopResetsAsLeaving,
} from '../src/auth/two-factor/second-step-reset-rules.js';
import { TwoFactorService } from '../src/auth/two-factor/two-factor.service.js';
import { TwoFactorTries } from '../src/auth/two-factor/two-factor-tries.js';
import { CryptoService } from '../src/common/services/crypto.service.js';
import { FakeRedis } from '../src/common/testing/fake-redis.js';
import { RecordRetentionService } from '../src/maintenance/record-retention.service.js';
import { OutboxService } from '../src/outbox/outbox.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';
import { untilBlockedBy } from './utils/until-blocked-by.js';

const PASSWORD = 'Password123!';
const NEW_PASSWORD = 'AnotherLongPassword456!';
const HOUR = 60 * 60 * 1000;
const ROUNDS = 6;
const CHECKED = {
  dateOfBirth: '1990-01-15',
  checks: ['LAST_PAYMENT'] as 'LAST_PAYMENT'[],
  note: 'Said the plan paid in January',
};

// Taking the second step off for whoever lost it, against the real database:
// it is done once, wholly or not at all, and never once something stopped it,
// whatever arrives at the same time. A mocked database cannot see two writes
// meet.
describe('Taking a second step off for whoever lost it (e2e)', () => {
  const id = uniqueSuffix();
  const email = `reset_${id}@example.com`;
  const otherEmail = `reset_other_${id}@example.com`;
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  // A second server, with connections of its own.
  const otherPrisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const settings: Record<string, string> = {
    ENCRYPTION_KEY: 'second-step-reset-spec-32-chars!!!',
    JWT_SECRET: 'second-step-reset-spec-access',
    JWT_REFRESH_SECRET: 'second-step-reset-spec-refresh',
  };
  const config = {
    get: (key: string) => settings[key],
    getOrThrow: (key: string) => settings[key],
  } as unknown as ConfigService;
  const crypto = new CryptoService(config);
  const sent = {
    failingWhenUnqueued: (act: () => Promise<unknown>) => act(),
    sends: true,
    sendSecondStepResetEmail: vi.fn().mockResolvedValue(undefined),
    dropQueuedEmail: vi.fn().mockResolvedValue(true),
    secondStepResetOutcomeMail: (to: string, _: string, step: string) => ({
      to,
      subject: step,
      html: 'h',
    }),
    queuedEmailState: vi.fn().mockResolvedValue('left'),
    sendRecoveryCodeUsedEmail: vi.fn().mockResolvedValue(undefined),
    sendRecoveryCodesMadeEmail: vi.fn().mockResolvedValue(undefined),
    sendPasswordChangedEmail: vi.fn().mockResolvedValue(undefined),
  };
  const notifications = { create: vi.fn().mockResolvedValue(undefined) };
  const cache = { get: vi.fn(), set: vi.fn(), del: vi.fn() };
  const redis = new FakeRedis();
  const tries = new TwoFactorTries(redis as never);
  const passwordTries = new PasswordChangeLimit(redis as never);
  const outboxOf = (db: PrismaService) => {
    const outbox = new OutboxService(db, {} as never);
    // Only written: nothing here hands it to a queue.
    vi.spyOn(outbox, 'triggerImmediatePublish').mockReturnValue(undefined);
    return outbox;
  };
  const resets = new SecondStepResetService(
    prisma,
    sent as never,
    sent as never,
    notifications as never,
    passwordTries,
    outboxOf(prisma),
    cache as never,
  );
  const serverOf = (db: PrismaService) =>
    new SecondStepResetDueService(
      db,
      sent as never,
      sent as never,
      outboxOf(db),
    );
  const due = serverOf(prisma);
  const otherDue = serverOf(otherPrisma);
  const twoFactor = new TwoFactorService(
    prisma,
    config,
    crypto,
    sent as never,
    tries,
    resets,
    { tellChanged: vi.fn() } as never,
  );
  const auth = authServices({
    prisma: prisma,
    jwt: new JwtService({}),
    config: config,
    emails: sent,
    delivery: sent,
    turnstile: { assertValid: vi.fn() },
    devices: { recordLogin: vi.fn() },
    crypto: crypto,
    passwordTries: passwordTries,
    codeTries: tries,
    notices: { tellNewDevice: vi.fn() },
  });

  const proofs = new SignInProofs(
    prisma,
    { provesSignIn: vi.fn().mockResolvedValue(true) } as never,
    passwordTries,
  );
  const signIns = new SignInsService(
    prisma,
    sent as never,
    proofs,
    cache as never,
    { tellChanged: vi.fn() } as never,
  );

  let userId = '';
  let signInId = '';
  let otherSignInId = '';
  let staffId = '';
  let password: string;
  let secret: string;
  let codes: string[];

  const appCode = () => generateSync({ secret });
  const start = (of = signInId) => resets.start(staffId, userId, of, CHECKED);
  const lastToken = () =>
    sent.sendSecondStepResetEmail.mock.lastCall?.[3].token as string;
  const confirmed = async () => {
    await start();
    await resets.confirm(lastToken(), PASSWORD);
    return lastToken();
  };
  // Confirmed, and a run saw already that its email left.
  const waiting = async () => {
    const token = await confirmed();
    await due.run();
    return token;
  };
  const dayLater = () => new Date(Date.now() + 24 * HOUR);
  const over = () => new Date(Date.now() + 73 * HOUR);
  const last = () =>
    prisma.secondStepReset.findFirstOrThrow({
      where: { signInId },
      orderBy: { createdAt: 'desc' },
    });
  // What a sign-in has of its second step, and its open sessions.
  const stateOf = async (of = signInId) => {
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { id: of },
      select: {
        isTwoFactorEnabled: true,
        twoFactorSecret: true,
        _count: { select: { recoveryCodes: true, refreshTokens: true } },
      },
    });
    return {
      on: signIn.isTwoFactorEnabled,
      secret: signIn.twoFactorSecret !== null,
      codes: signIn._count.recoveryCodes,
      sessions: signIn._count.refreshTokens,
    };
  };
  const done = () =>
    prisma.adminAuditLog.count({
      where: { targetId: userId, action: 'SECOND_STEP_RESET_DONE' },
    });
  const doneEmails = () =>
    prisma.outboxEvent.count({
      where: { payload: { path: ['to'], equals: email } },
    });
  const OFF = { on: false, secret: false, codes: 0, sessions: 0 };

  beforeAll(async () => {
    password = await hashPassword(PASSWORD);
    const profile = (name: string) => ({
      username: `reset_${name}_${id}`,
      fullName: name,
    });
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
    await prisma.profile.create({
      data: { ...profile('one'), userId, signInId },
    });
    await prisma.profile.create({
      data: { ...profile('two'), userId, signInId: otherSignInId },
    });
    const staff = await prisma.adminIdentity.create({
      data: {
        email: `staff_${id}@example.com`,
        passwordHash: 'none',
        displayName: 'Staff',
      },
      select: { id: true },
    });
    staffId = staff.id;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    secret = generateSecret();
    for (const key of redis.keys()) await redis.del(key);
    await prisma.secondStepReset.deleteMany({
      where: { signIn: { userId } },
    });
    await prisma.adminAuditLog.deleteMany({ where: { targetId: userId } });
    await prisma.outboxEvent.deleteMany({
      where: { payload: { path: ['to'], equals: email } },
    });
    await turnedOn();
  });

  // Both sign-ins with the second step on, ten codes and an open session.
  async function turnedOn() {
    await prisma.refreshToken.deleteMany({ where: { userId } });
    for (const each of [otherSignInId, signInId]) {
      await prisma.signIn.update({
        where: { id: each },
        data: {
          password,
          isTwoFactorEnabled: false,
          twoFactorSecret: crypto.encrypt(secret),
          twoFactorLastTimeStep: null,
          passwordResetRequiredAt: null,
          passwordResetByEmailAt: null,
        },
      });
      const familyId = `family-${uniqueSuffix()}`;
      await prisma.refreshToken.create({
        data: {
          token: `token-${uniqueSuffix()}`,
          userId,
          signInId: each,
          familyId,
          expiresAt: new Date(Date.now() + 24 * HOUR),
        },
      });
      codes = await twoFactor.turnOnTwoFactorAuthentication(
        { userId, signInId: each, sessionId: familyId },
        appCode(),
      );
      await prisma.signIn.update({
        where: { id: each },
        data: { twoFactorLastTimeStep: null },
      });
    }
  }

  afterAll(async () => {
    await prisma.adminAuditLog.deleteMany({ where: { targetId: userId } });
    await prisma.outboxEvent.deleteMany({
      where: { payload: { path: ['to'], equals: email } },
    });
    await prisma.adminIdentity.deleteMany({ where: { id: staffId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    await otherPrisma.$disconnect();
  });

  it('goes off three days after it is confirmed, however late the run is, and only for its sign-in', async () => {
    await start();
    // Not before it is confirmed.
    await due.run(new Date(Date.now() + 23 * HOUR));
    expect(await stateOf()).toMatchObject({ on: true, codes: 10 });

    await resets.confirm(lastToken(), PASSWORD);
    await due.run();
    await due.run(new Date(Date.now() + 71 * HOUR));
    expect(await stateOf()).toEqual({
      on: true,
      secret: true,
      codes: 10,
      sessions: 1,
    });

    await due.run(new Date(Date.now() + 30 * 24 * HOUR));
    expect(await stateOf()).toEqual(OFF);
    expect(await stateOf(otherSignInId)).toEqual({
      on: true,
      secret: true,
      codes: 10,
      sessions: 1,
    });
    expect(await last()).toMatchObject({ state: 'DONE', endedBy: null });
    expect([await done(), await doneEmails()]).toEqual([1, 1]);
    // From then on the password is enough.
    await expect(
      auth.signIn.login({ identifier: email, password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('keeps neither the link nor a way to it, and nothing of the note leaves the row', async () => {
    const token = await waiting();
    const rows = await prisma.$queryRaw<{ row: string }[]>`
      SELECT row_to_json(r)::text AS row FROM second_step_resets r
      WHERE "signInId" = ${signInId}`;
    expect(JSON.stringify(rows)).not.toContain(token);
    const audit = await prisma.adminAuditLog.findMany({
      where: { targetId: userId },
    });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/January|DATE_OF_BIRTH/);

    await resets.stopByLink(token);
    const [{ tokenHash }] = await prisma.$queryRaw<
      { tokenHash: string | null }[]
    >`SELECT "tokenHash" FROM second_step_resets WHERE "signInId" = ${signInId}`;
    expect(tokenHash).toBeNull();
    for (const again of [
      () => resets.ofLink(token),
      () => resets.confirm(token, PASSWORD),
      () => resets.stopByLink(token),
    ]) {
      await expect(again()).rejects.toMatchObject({
        errorCode: 'SECOND_STEP_RESET_LINK_INVALID',
      });
    }
  });

  it('is started once when several ask at the same time, and again once the first ends', async () => {
    const asked = await Promise.allSettled([1, 2, 3, 4].map(() => start()));

    expect(asked.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
    for (const one of asked) {
      if (one.status === 'rejected') {
        expect(one.reason).toMatchObject({
          errorCode: 'SECOND_STEP_RESET_OPEN',
        });
      }
    }
    // Another sign-in of the same person has its own.
    await start(otherSignInId);
    await resets.stopByLink(
      sent.sendSecondStepResetEmail.mock.calls[0][3].token as string,
    );
    await start();
    expect(
      await prisma.secondStepReset.count({ where: { signIn: { userId } } }),
    ).toBe(3);
  });

  it('holds one open at most even for a write that does not ask first', async () => {
    await start();
    await expect(
      prisma.secondStepReset.create({
        data: { signInId, note: 'x', confirmBy: over() },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('is done once when two servers run at the same time', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await turnedOn();
      await waiting();
      const at = over();
      await Promise.all([due.run(at), otherDue.run(at), due.run(at)]);

      expect(await last()).toMatchObject({ state: 'DONE', endedBy: null });
      expect(await stateOf()).toEqual(OFF);
      expect([await done(), await doneEmails()]).toEqual([
        round + 1,
        round + 1,
      ]);
    }
  });

  it.each([
    ['the link', (token: string) => resets.stopByLink(token)],
    ['the settings', () => resets.stopFromSettings({ userId, signInId })],
    [
      'staff',
      async () => resets.stopByStaff(staffId, userId, (await last()).id),
    ],
  ])(
    'is either stopped by %s or done, never half of each, when both come at once',
    async (_, stop) => {
      for (let round = 0; round < ROUNDS; round++) {
        await turnedOn();
        const token = await waiting();
        const doneBefore = await done();
        const [stopped] = await Promise.allSettled([
          stop(token),
          otherDue.run(over()),
        ]);

        const { state } = await last();
        if (stopped.status === 'fulfilled') {
          expect(state).toBe('STOPPED');
          expect(await stateOf()).toEqual({
            on: true,
            secret: true,
            codes: 10,
            sessions: 1,
          });
          expect(await done()).toBe(doneBefore);
        } else {
          expect(state).toBe('DONE');
          expect(await stateOf()).toEqual(OFF);
          expect(await done()).toBe(doneBefore + 1);
        }
      }
    },
  );

  it.each([
    ['a code of the app', () => ({ twoFactorCode: appCode() })],
    ['a recovery code', () => ({ recoveryCode: codes[0] })],
  ])(
    'is stopped by a sign-in with %s, or done before it, when both come at once',
    async (_, given) => {
      for (let round = 0; round < ROUNDS; round++) {
        await turnedOn();
        await waiting();
        const [opened] = await Promise.allSettled([
          auth.signIn.login({
            identifier: email,
            password: PASSWORD,
            ...given(),
          }),
          otherDue.run(over()),
        ]);

        const { state, endedBy } = await last();
        const { on } = await stateOf();
        if (state === 'STOPPED') {
          expect(endedBy).toBe('SECOND_STEP');
          expect(opened.status).toBe('fulfilled');
          expect(on).toBe(true);
        } else {
          expect(state).toBe('DONE');
          expect(on).toBe(false);
        }
      }
    },
  );

  it('finds nothing left to do when it had to wait for whoever stopped it', async () => {
    await waiting();
    let run: Promise<void> | undefined;
    await prisma.$transaction(async (tx) => {
      await stopReset(tx, { signInId }, 'SETTINGS');
      run = otherDue.run(over());
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await run;

    expect(await last()).toMatchObject({ state: 'STOPPED' });
    expect(await stateOf()).toMatchObject({ on: true, codes: 10 });
  });

  it.each([
    [
      'signing in with a code of the app',
      'SECOND_STEP',
      () =>
        auth.signIn.login({
          identifier: email,
          password: PASSWORD,
          twoFactorCode: appCode(),
        }),
    ],
    [
      'signing in with a recovery code',
      'SECOND_STEP',
      () =>
        auth.signIn.login({
          identifier: email,
          password: PASSWORD,
          recoveryCode: codes[0],
        }),
    ],
    [
      'signing in with a passkey',
      'SECOND_STEP',
      () => auth.signIn.loginById(userId, {}, signInId),
    ],
    [
      'making new recovery codes',
      'SECOND_STEP',
      () => twoFactor.makeRecoveryCodes(userId, appCode(), signInId),
    ],
    [
      'turning it off in the settings',
      'SECOND_STEP',
      () =>
        twoFactor.turnOffTwoFactorAuthentication(
          userId,
          { recoveryCode: codes[1] },
          signInId,
        ),
    ],
    [
      'changing the password',
      'PASSWORD',
      async () => {
        const { familyId } = await prisma.refreshToken.findFirstOrThrow({
          where: { signInId },
          select: { familyId: true },
        });
        await auth.passwords.changePassword(
          { userId, signInId, sessionId: familyId ?? undefined },
          { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        );
      },
    ],
    [
      'resetting the password',
      'PASSWORD',
      async () => {
        await prisma.signIn.update({
          where: { id: signInId },
          data: {
            resetToken: `reset-${id}`,
            resetTokenExpires: new Date(Date.now() + HOUR),
          },
        });
        await auth.passwords.resetPassword({
          token: `reset-${id}`,
          newPassword: NEW_PASSWORD,
        });
      },
    ],
  ])('is stopped by %s', async (_, endedBy, act) => {
    await waiting();
    await act();

    expect(await last()).toMatchObject({ state: 'STOPPED', endedBy });
    await due.run(over());
    expect(await last()).toMatchObject({ state: 'STOPPED', endedBy });
    expect(await done()).toBe(0);
  });

  it('is not stopped by a wrong code, a wrong password or a sign-in of another of the person', async () => {
    await waiting();
    for (const given of [
      { twoFactorCode: '000000' },
      { recoveryCode: 'aaaaa-aaaaa' },
      { password: 'NotThePassword1!' },
      {},
    ]) {
      await expect(
        auth.signIn.login({ identifier: email, password: PASSWORD, ...given }),
      ).rejects.toThrow();
    }
    await auth.signIn.login({
      identifier: otherEmail,
      password: PASSWORD,
      twoFactorCode: appCode(),
    });

    expect(await last()).toMatchObject({ state: 'WAITING' });
  });

  it('never waits on a password that was reset at the same instant', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await turnedOn();
      await prisma.signIn.update({
        where: { id: signInId },
        data: {
          resetToken: `reset-${id}-${round}`,
          resetTokenExpires: new Date(Date.now() + HOUR),
        },
      });
      await start();
      await Promise.allSettled([
        resets.confirm(lastToken(), PASSWORD),
        auth.passwords.resetPassword({
          token: `reset-${id}-${round}`,
          newPassword: NEW_PASSWORD,
        }),
      ]);

      expect(await last()).toMatchObject({
        state: 'STOPPED',
        endedBy: 'PASSWORD',
      });
    }
  });

  it('ends without taking anything off when its person was given staff access meanwhile', async () => {
    await waiting();
    await prisma.adminIdentity.update({
      where: { id: staffId },
      data: { linkedUserId: userId },
    });
    await due.run(over());
    await prisma.adminIdentity.update({
      where: { id: staffId },
      data: { linkedUserId: null },
    });

    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'NOT_ALLOWED',
    });
    expect(await stateOf()).toMatchObject({ on: true, codes: 10 });
    // And its person is told that it was not done.
    expect(await outcomes()).toEqual(['notDone']);
  });

  const outcomes = async () =>
    (
      await prisma.outboxEvent.findMany({
        where: { payload: { path: ['to'], equals: email } },
        select: { payload: true },
      })
    ).map(({ payload }) => (payload as { subject: string }).subject);

  it('ends without taking anything off when the password has to be reset meanwhile', async () => {
    await waiting();
    await prisma.signIn.update({
      where: { id: signInId },
      data: { passwordResetRequiredAt: new Date() },
    });
    await due.run(over());

    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'NOT_ALLOWED',
    });
    expect(await stateOf()).toMatchObject({ on: true, codes: 10 });
  });

  it('is not for whoever only reads the mailbox: neither started nor confirmed after a reset by email', async () => {
    await start();
    const token = lastToken();
    await prisma.signIn.update({
      where: { id: signInId },
      data: {
        resetToken: `mailbox-${id}`,
        resetTokenExpires: new Date(Date.now() + HOUR),
      },
    });
    await auth.passwords.resetPassword({
      token: `mailbox-${id}`,
      newPassword: NEW_PASSWORD,
    });

    await expect(resets.confirm(token, NEW_PASSWORD)).rejects.toMatchObject({
      errorCode: 'SECOND_STEP_RESET_LINK_INVALID',
    });
    const refusal = await start().catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      errorCode: 'SECOND_STEP_RESET_PASSWORD_RECENT',
    });
    const { until } = (refusal as { details: { until: Date } }).details;
    const days = (until.getTime() - Date.now()) / (24 * HOUR);
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    // The other sign-in of the person is not held by it.
    await start(otherSignInId);
  });

  it('is refused when the staff access is under another email of the person', async () => {
    await prisma.adminIdentity.update({
      where: { id: staffId },
      data: { email: otherEmail.toUpperCase() },
    });
    const refusal = await start().catch((error: unknown) => error);
    await prisma.adminIdentity.update({
      where: { id: staffId },
      data: { email: `staff_${id}@example.com` },
    });

    expect(refusal).toMatchObject({ errorCode: 'SECOND_STEP_RESET_STAFF' });
  });

  it('is never done to somebody who was not told: it is to be confirmed again', async () => {
    await start();
    // The server goes down between the confirmation and the email.
    const token = lastToken();
    await prisma.secondStepReset.updateMany({
      where: { signInId },
      data: { state: 'WAITING', confirmedAt: new Date() },
    });
    await expect(resets.ofLink(token)).resolves.toMatchObject({
      state: 'UNCONFIRMED',
    });
    // Still time to tell them: it is left alone.
    await due.run(new Date(Date.now() + HOUR / 12));
    expect(await last()).toMatchObject({ state: 'WAITING' });

    sent.queuedEmailState.mockResolvedValueOnce('unknown');
    await due.run(new Date(Date.now() + HOUR));
    expect(await last()).toMatchObject({
      state: 'UNCONFIRMED',
      confirmedAt: null,
    });
    await expect(resets.confirm(token, PASSWORD)).resolves.toMatchObject({
      state: 'WAITING',
    });
    const { toldAt, endsAt } = await last();
    expect((endsAt?.getTime() ?? 0) - (toldAt?.getTime() ?? 0)).toBe(72 * HOUR);
  });

  it('is not done, whatever its dates say, while it is not written that its person was told', async () => {
    await start();
    await prisma.secondStepReset.updateMany({
      where: { signInId },
      data: { state: 'WAITING', confirmedAt: over(), endsAt: new Date(0) },
    });
    await due.run(over());
    expect(sent.queuedEmailState).not.toHaveBeenCalled();

    expect(await last()).toMatchObject({ state: 'WAITING' });
    expect(await stateOf()).toMatchObject({ on: true });
  });

  it('waits while its email has not left, and ends when it could not be delivered', async () => {
    await confirmed();
    sent.queuedEmailState.mockResolvedValueOnce('waiting');
    await due.run();
    expect(await last()).toMatchObject({ state: 'WAITING', emailLeftAt: null });

    sent.queuedEmailState.mockResolvedValueOnce('givenUp');
    await due.run();
    await notTold();
    expect(sent.dropQueuedEmail).not.toHaveBeenCalled();
  });

  const notTold = async () => {
    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'NOT_TOLD',
      emailLeftAt: null,
    });
    expect(await stateOf()).toMatchObject({ on: true, codes: 10 });
    // Its person, who confirmed it, is told that it was not done.
    expect(await outcomes()).toEqual(['notDone']);
    // Staff read it in the account.
    const [first] = await resets.ofAccount(userId);
    expect(first.reset).toMatchObject({
      state: 'STOPPED',
      endedBy: 'NOT_TOLD',
    });
  };

  it.each([
    ['after its email got to the queue', 'left', HOUR],
    ['before, and it can no longer be confirmed again', 'unknown', 25 * HOUR],
  ])(
    'ends when the server went down %s, and says that it was not done',
    async (_, state, after) => {
      await start();
      const token = lastToken();
      await prisma.secondStepReset.updateMany({
        where: { signInId },
        data: { state: 'WAITING', confirmedAt: new Date() },
      });
      sent.queuedEmailState.mockResolvedValueOnce(state);
      await due.run(new Date(Date.now() + after));

      await notTold();
      await expect(resets.confirm(token, PASSWORD)).rejects.toMatchObject({
        errorCode: 'SECOND_STEP_RESET_LINK_INVALID',
      });
    },
  );

  it('ends when a day after the confirmation its email has not left, and the email leaves no more', async () => {
    const token = await confirmed();
    sent.queuedEmailState.mockResolvedValueOnce('waiting');
    await due.run(dayLater());

    await notTold();
    const { id: resetId, confirmedAt } = await last();
    expect(sent.dropQueuedEmail.mock.calls).toEqual([
      [`second-step-reset-${resetId}-${confirmedAt?.getTime()}`],
    ]);
    await expect(resets.ofLink(token)).rejects.toMatchObject({
      errorCode: 'SECOND_STEP_RESET_LINK_INVALID',
    });
  });

  it.each([
    ['the queue does not know its email', 'unknown', () => new Date()],
    ['its email is first seen to have left too late', 'left', dayLater],
  ])('ends when %s', async (_, state, at) => {
    await confirmed();
    sent.queuedEmailState.mockResolvedValueOnce(state);
    await due.run(at());
    await notTold();
  });

  it('leaves two days at least from when its email is seen to have left', async () => {
    await confirmed();
    const seen = new Date(Date.now() + 24 * HOUR - 5000);
    await due.run(seen);

    const { state, emailLeftAt, endsAt } = await last();
    expect({ state, emailLeftAt }).toEqual({
      state: 'WAITING',
      emailLeftAt: seen,
    });
    expect((endsAt?.getTime() ?? 0) - seen.getTime()).toBeGreaterThanOrEqual(
      48 * HOUR,
    );
    // From then on the queue may forget it.
    sent.queuedEmailState.mockClear();
    await due.run(over());
    expect(sent.queuedEmailState).not.toHaveBeenCalled();
    expect(await last()).toMatchObject({ state: 'DONE' });
  });

  it('is never done in the run that first sees its email left, however late that run is', async () => {
    await confirmed();
    await due.run(over());
    await notTold();
    expect(await done()).toBe(0);
  });

  it('is not started for an account without a date of birth, and staff see so before', async () => {
    const dateOfBirth = new Date('1990-01-15');
    const born = (date: Date | null) =>
      prisma.user.update({
        where: { id: userId },
        data: { dateOfBirth: date },
      });
    expect(await resets.ofAccount(userId)).toMatchObject([
      { hasDateOfBirth: true },
      { hasDateOfBirth: true },
    ]);
    await born(null);
    const [listed, refusal] = [
      await resets.ofAccount(userId),
      await start().catch((error: unknown) => error),
    ];
    await born(dateOfBirth);

    expect(listed).toMatchObject([
      { hasDateOfBirth: false },
      { hasDateOfBirth: false },
    ]);
    expect(JSON.stringify(listed)).not.toMatch(/dateOfBirth"/);
    expect(refusal).toMatchObject({
      errorCode: 'SECOND_STEP_RESET_NO_BIRTH_DATE',
    });
    expect(await prisma.secondStepReset.count({ where: { signInId } })).toBe(0);
  });

  const failedTries = () =>
    prisma.adminAuditLog.findMany({
      where: { targetId: userId, action: 'SECOND_STEP_RESET_CHECK_FAILED' },
      orderBy: { createdAt: 'asc' },
    });
  // As another member of staff typed it, on the server that is asked.
  const wrong = (of = signInId, by = resets) =>
    by.start(staffId, userId, of, { ...CHECKED, dateOfBirth: '1991-02-16' });
  const mismatch = { errorCode: 'SECOND_STEP_RESET_CHECK_FAILED' };
  const spent = { errorCode: 'SECOND_STEP_RESET_CHECKS_SPENT' };

  it('is not started with another date of birth, and only that a check failed is kept', async () => {
    const refusal = await wrong().catch((error: unknown) => error);

    expect(refusal).toMatchObject(mismatch);
    expect(await prisma.secondStepReset.count({ where: { signInId } })).toBe(0);
    expect(sent.sendSecondStepResetEmail).not.toHaveBeenCalled();
    const kept = await failedTries();
    expect(kept).toMatchObject([
      { adminId: staffId, details: JSON.stringify({ signInId }) },
    ]);
    expect(JSON.stringify([refusal, kept])).not.toMatch(/199[01]/);

    await start();
    expect(await last()).toMatchObject({ state: 'UNCONFIRMED' });
    const [{ checks }] = await prisma.secondStepReset.findMany({
      where: { signInId },
      select: { checks: true },
    });
    expect(checks).toEqual(['DATE_OF_BIRTH', 'LAST_PAYMENT']);
  });

  it('takes three wrong dates in a day for the whole account, and then none, not even the right one', async () => {
    for (const each of [signInId, otherSignInId, signInId]) {
      await expect(wrong(each)).rejects.toMatchObject(mismatch);
    }
    for (const each of [signInId, otherSignInId]) {
      await expect(wrong(each)).rejects.toMatchObject(spent);
      await expect(start(each)).rejects.toMatchObject(spent);
    }
    expect(await failedTries()).toHaveLength(3);

    // The first of them a day ago: one more is taken.
    const [first] = await failedTries();
    await prisma.adminAuditLog.update({
      where: { id: first.id },
      data: { createdAt: new Date(Date.now() - 24 * HOUR) },
    });
    await start();
    expect(await last()).toMatchObject({ state: 'UNCONFIRMED' });
  });

  it('takes only one of two wrong dates that arrive at once when one is left, on two servers and two sign-ins', async () => {
    const otherResets = new SecondStepResetService(
      otherPrisma,
      sent as never,
      sent as never,
      notifications as never,
      passwordTries,
      outboxOf(otherPrisma),
      cache as never,
    );
    for (let round = 0; round < ROUNDS; round += 1) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: userId } });
      await wrong().catch(() => undefined);
      await wrong().catch(() => undefined);

      const refusals = await Promise.all([
        wrong(signInId, resets).catch((error: unknown) => error),
        wrong(otherSignInId, otherResets).catch((error: unknown) => error),
      ]);

      expect(
        refusals.map((one) => (one as typeof spent).errorCode).sort(),
      ).toEqual([spent.errorCode, mismatch.errorCode].sort());
      expect(await failedTries()).toHaveLength(3);
    }
  });

  it('shows staff no date of birth in the detail of the account or in what a change of it answers', async () => {
    const detail = await adminUserServices({ prisma }).users.getUserDetail(
      userId,
    );
    const changed = await prisma.user.update({
      where: { id: userId },
      data: { isActive: true },
      include: { profiles: true },
    });

    expect([detail.email, changed.email]).toEqual([email, email]);
    expect(JSON.stringify([detail, changed])).not.toMatch(
      /1990-01-15|dateOfBirth"/,
    );
  });

  it('is stopped by a passkey of that sign-in given in the settings, and not by that of another', async () => {
    const passkeys = new PasskeyService(
      prisma,
      config,
      {} as never,
      {} as never,
    );
    const proof = vi.spyOn(passkeys, 'verifyAuthentication');
    const proves = (of: string) => {
      proof.mockResolvedValue({
        verified: true,
        userId,
        signInId: of,
        passkeyId: 'passkey',
        userVerified: true,
      });
      return passkeys.provesSignIn({ userId, signInId: of, email }, {});
    };
    await waiting();
    await expect(proves(otherSignInId)).resolves.toBe(true);
    expect(await last()).toMatchObject({ state: 'WAITING' });

    await expect(proves(signInId)).resolves.toBe(true);
    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'SECOND_STEP',
    });
  });

  // Two passkeys of the sign-in, and one of the other.
  const givePasskeys = async () => {
    await prisma.passkey.deleteMany({ where: { userId } });
    const made: string[] = [];
    for (const each of [signInId, signInId, otherSignInId]) {
      const { id: passkeyId } = await prisma.passkey.create({
        data: {
          userId,
          signInId: each,
          credentialID: `credential-${uniqueSuffix()}`,
          publicKey: Buffer.from('key'),
          counter: 0,
        },
        select: { id: true },
      });
      made.push(passkeyId);
    }
    return made;
  };
  const passkeysOf = (of: string) =>
    prisma.passkey.count({ where: { signInId: of } });
  const startRemoving = (by = staffId) =>
    resets.start(by, userId, signInId, { ...CHECKED, removesPasskeys: true });
  const removing = async (by = staffId) => {
    await startRemoving(by);
    await resets.confirm(lastToken(), PASSWORD);
    await due.run();
  };
  const otherStaff = async () => {
    const { id: other } = await prisma.adminIdentity.create({
      data: {
        email: `staff_${uniqueSuffix()}@example.com`,
        passwordHash: 'none',
        displayName: 'Other staff',
      },
      select: { id: true },
    });
    onTestFinished(async () => {
      await prisma.adminIdentity.deleteMany({ where: { id: other } });
    });
    return other;
  };

  it('removes the passkeys of its sign-in only, and what a passkey session does meanwhile does not stop it', async () => {
    const [passkeyId] = await givePasskeys();
    await removing();
    await auth.signIn.loginById(userId, {}, signInId, passkeyId);
    await twoFactor.makeRecoveryCodes(userId, appCode(), signInId);
    // Not even with the second step off.
    await prisma.signIn.update({
      where: { id: signInId },
      data: { twoFactorLastTimeStep: null },
    });
    await twoFactor.turnOffTwoFactorAuthentication(
      userId,
      { code: appCode() },
      signInId,
    );
    expect(await last()).toMatchObject({ state: 'WAITING' });

    await due.run(over());

    expect(await last()).toMatchObject({ state: 'DONE' });
    expect(await stateOf()).toEqual(OFF);
    expect([
      await passkeysOf(signInId),
      await passkeysOf(otherSignInId),
    ]).toEqual([0, 1]);
    expect(await stateOf(otherSignInId)).toMatchObject({ on: true });
  });

  it('comes back from a deletion only when both steps of the sign-in are right', async () => {
    const isActive = async () =>
      (
        await prisma.user.findUniqueOrThrow({
          where: { id: userId },
          select: { isActive: true },
        })
      ).isActive;
    onTestFinished(async () => {
      await prisma.user.update({
        where: { id: userId },
        data: { isActive: true, deletedAt: null, scheduledDeletionAt: null },
      });
    });
    await prisma.user.update({
      where: { id: userId },
      data: {
        isActive: false,
        deletedAt: new Date(),
        scheduledDeletionAt: new Date(Date.now() + 24 * HOUR),
      },
    });
    const given = { identifier: email, password: PASSWORD };

    await expect(auth.signIn.login(given)).rejects.toMatchObject({
      status: 401,
    });
    expect(await isActive()).toBe(false);
    await auth.signIn.login({ ...given, twoFactorCode: appCode() });
    expect(await isActive()).toBe(true);
  });

  it.each(['the password and the second step', 'a passkey'])(
    'calls off a deletion with %s even while its only Profile is paused, and opens no session',
    async (way) => {
      const [passkeyId] = await givePasskeys();
      const paused = (until: Date | null) =>
        prisma.profile.updateMany({
          where: { signInId },
          data: {
            suspendedUntil: until,
            suspensionCause: until ? 'COMPROMISED' : null,
          },
        });
      const read = () =>
        prisma.user.findUniqueOrThrow({
          where: { id: userId },
          select: { isActive: true, scheduledDeletionAt: true },
        });
      onTestFinished(async () => {
        await paused(null);
        await prisma.user.update({
          where: { id: userId },
          data: { isActive: true, deletedAt: null, scheduledDeletionAt: null },
        });
      });
      await paused(new Date(Date.now() + 30 * 24 * HOUR));
      await prisma.user.update({
        where: { id: userId },
        data: {
          isActive: false,
          deletedAt: new Date(),
          scheduledDeletionAt: new Date(Date.now() + 24 * HOUR),
        },
      });
      const sessions = await prisma.refreshToken.count({ where: { userId } });
      const given = { identifier: email, password: PASSWORD };
      const withPasskey = way === 'a passkey';

      // Nothing comes back for whoever proves only half of it.
      await expect(
        withPasskey
          ? auth.signIn.loginById(userId, {}, signInId, 'gone')
          : auth.signIn.login(given),
      ).rejects.toMatchObject({ status: withPasskey ? 400 : 401 });
      expect(await read()).toMatchObject({ isActive: false });
      await expect(
        withPasskey
          ? auth.signIn.loginById(userId, {}, signInId, passkeyId)
          : auth.signIn.login({ ...given, twoFactorCode: appCode() }),
      ).rejects.toMatchObject({ response: { message: 'ACCOUNT_SUSPENDED' } });

      expect(await read()).toEqual({
        isActive: true,
        scheduledDeletionAt: null,
      });
      expect(await prisma.refreshToken.count({ where: { userId } })).toBe(
        sessions,
      );
    },
  );

  it('goes on when a session asks to delete the account, which comes back without them', async () => {
    await givePasskeys();
    const leaves = (days: number) =>
      prisma.user.update({
        where: { id: userId },
        data: {
          isActive: false,
          deletedAt: new Date(),
          scheduledDeletionAt: new Date(Date.now() + days * 24 * HOUR),
        },
      });
    onTestFinished(async () => {
      await prisma.user.update({
        where: { id: userId },
        data: { isActive: true, deletedAt: null, scheduledDeletionAt: null },
      });
    });
    // It would be gone before the wait is over: confirmed, it comes back.
    await leaves(1);
    await removing();
    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { isActive: true, deletedAt: true, scheduledDeletionAt: true },
      }),
    ).toEqual({ isActive: true, deletedAt: null, scheduledDeletionAt: null });
    // Asked for again while it waits.
    await leaves(30);

    await due.run(over());

    expect(await last()).toMatchObject({ state: 'DONE' });
    expect(await passkeysOf(signInId)).toBe(0);
  });

  it('keeps the sign-in with its Profile, whatever proves the session, while it is open', async () => {
    await givePasskeys();
    await removing();
    const { id: profileId } = await prisma.profile.findFirstOrThrow({
      where: { signInId },
      select: { id: true },
    });
    const { familyId } = await prisma.refreshToken.findFirstOrThrow({
      where: { signInId },
      select: { familyId: true },
    });
    const session = { userId, signInId, sessionId: familyId ?? undefined };
    const share = () =>
      signIns.share(
        session,
        { profileId, signInId: otherSignInId },
        { currentPassword: PASSWORD },
      );

    await expect(
      proofs.assert(session, { passkeyAssertion: { id: 'any' } }),
    ).rejects.toMatchObject({ errorCode: 'PASSKEYS_PROVE_NOTHING' });
    await expect(share()).rejects.toMatchObject({
      errorCode: 'PASSKEYS_IN_QUESTION',
    });
    expect(
      await prisma.profile.count({ where: { id: profileId, signInId } }),
    ).toBe(1);
    expect(await last()).toMatchObject({ state: 'WAITING' });
  });

  it('moves a Profile only from the sign-in that was asked about', async () => {
    const { id: profileId } = await prisma.profile.findFirstOrThrow({
      where: { signInId },
      select: { id: true },
    });
    const { familyId } = await prisma.refreshToken.findFirstOrThrow({
      where: { signInId },
      select: { familyId: true },
    });
    const { id: third } = await prisma.signIn.create({
      data: { userId, email: `third_${uniqueSuffix()}@example.com`, password },
      select: { id: true },
    });
    onTestFinished(async () => {
      await prisma.profile.update({
        where: { id: profileId },
        data: { signInId },
      });
      await prisma.signIn.deleteMany({ where: { id: third } });
    });
    let moved: Promise<unknown> | undefined;
    // Another request moves it once this one has read where it is.
    await otherPrisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await holdSignIn(tx, signInId);
      moved = signIns
        .share(
          { userId, signInId, sessionId: familyId ?? undefined },
          { profileId, signInId: otherSignInId },
          { currentPassword: PASSWORD },
        )
        .catch((error) => error);
      expect(await untilBlockedBy(prisma, pid), 'nothing waited').toBe(true);
      await tx.profile.update({
        where: { id: profileId },
        data: { signInId: third },
      });
    });

    expect(await moved).toMatchObject({ errorCode: 'SIGN_IN_NOT_FOUND' });
    expect(
      await prisma.profile.count({ where: { id: profileId, signInId: third } }),
    ).toBe(1);
  });

  it('ends when its person, back in, turns the second step on again, and what they set up stays', async () => {
    await givePasskeys();
    await removing();
    await prisma.signIn.update({
      where: { id: signInId },
      data: { isTwoFactorEnabled: false, twoFactorLastTimeStep: null },
    });
    const { familyId } = await prisma.refreshToken.findFirstOrThrow({
      where: { signInId },
      select: { familyId: true },
    });
    await twoFactor.turnOnTwoFactorAuthentication(
      { userId, signInId, sessionId: familyId ?? undefined },
      appCode(),
    );
    await due.run(over());

    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'SECOND_STEP',
    });
    expect(await stateOf()).toMatchObject({ on: true });
    expect(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['subject'], equals: 'notDonePasskeys' } },
      }),
    ).toBe(1);
    // It was no objection.
    expect((await resets.ofAccount(userId))[0]).toMatchObject({
      isObjected: false,
    });
  });

  it('leaves the passkeys when it was not asked to remove them', async () => {
    await givePasskeys();
    await waiting();
    await due.run(over());
    expect(await last()).toMatchObject({ state: 'DONE' });
    expect(await passkeysOf(signInId)).toBe(2);
  });

  it('is stopped by whoever signs in with the password and a code', async () => {
    await givePasskeys();
    await removing();
    await auth.signIn.login({
      identifier: email,
      password: PASSWORD,
      twoFactorCode: appCode(),
    });
    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'SECOND_STEP',
    });
  });

  it.each([
    [false, 'STOPPED', 'ACCOUNT_DELETION'],
    [true, 'WAITING', null],
  ])(
    'stops when its person asks to delete the account, unless it removes the passkeys (%s)',
    async (removesPasskeys, state, endedBy) => {
      await givePasskeys();
      await (removesPasskeys ? removing() : waiting());

      await stopResetsAsLeaving(prisma, userId);

      expect(await last()).toMatchObject({ state, endedBy });
    },
  );

  it('stops with an objection, and only another member of staff goes on, whom the settings do not stop', async () => {
    await givePasskeys();
    await removing();
    await resets.stopFromSettings({ userId, signInId });
    await due.run(over());
    expect(await passkeysOf(signInId)).toBe(2);
    // Its person is told that somebody in the account objected.
    expect(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['subject'], equals: 'objected' } },
      }),
    ).toBe(1);
    expect(
      (await resets.ofAccount(userId)).map(({ passkeys, isObjected }) => ({
        passkeys,
        isObjected,
      })),
    ).toEqual([
      { passkeys: 2, isObjected: true },
      { passkeys: 1, isObjected: false },
    ]);

    await expect(startRemoving()).rejects.toMatchObject({
      errorCode: 'SECOND_STEP_RESET_OTHER_STAFF',
    });
    // One that nobody confirms does not make the objection go away.
    const other = await otherStaff();
    await startRemoving(other);
    await due.run(new Date(Date.now() + 25 * HOUR));
    expect(await last()).toMatchObject({ state: 'EXPIRED' });
    await expect(startRemoving(other)).rejects.toMatchObject({
      errorCode: 'SECOND_STEP_RESET_OTHER_STAFF',
    });

    await removing();
    await expect(
      resets.stopFromSettings({ userId, signInId }),
    ).rejects.toMatchObject({ errorCode: 'SECOND_STEP_RESET_DECIDED' });
    await due.run(over());
    expect(await last()).toMatchObject({ state: 'DONE' });
    expect(await passkeysOf(signInId)).toBe(0);
    expect((await resets.ofAccount(userId))[0]).toMatchObject({
      isObjected: false,
    });
  });

  it('is stopped after an objection by the link of its email and by a new password', async () => {
    await givePasskeys();
    await removing();
    await resets.stopFromSettings({ userId, signInId });
    await removing(await otherStaff());
    await resets.stopByLink(lastToken());
    expect(await last()).toMatchObject({ state: 'STOPPED', endedBy: 'LINK' });

    await removing();
    const { familyId } = await prisma.refreshToken.findFirstOrThrow({
      where: { signInId },
      select: { familyId: true },
    });
    await auth.passwords.changePassword(
      { userId, signInId, sessionId: familyId ?? undefined },
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    );
    expect(await last()).toMatchObject({
      state: 'STOPPED',
      endedBy: 'PASSWORD',
    });
  });

  it('leaves no session open with a passkey it removes, when both come at once', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await turnedOn();
      const [passkeyId] = await givePasskeys();
      await removing();
      const [opened] = await Promise.allSettled([
        auth.signIn.loginById(userId, {}, signInId, passkeyId),
        otherDue.run(over()),
      ]);
      expect(await last()).toMatchObject({ state: 'DONE' });
      expect(await stateOf()).toEqual(OFF);
      if (opened.status === 'rejected') {
        expect(opened.reason).toMatchObject({ errorCode: 'PASSKEY_REFUSED' });
      }
    }
  });

  it('waits for a removal that is being written before it opens a session with a passkey', async () => {
    const [passkeyId] = await givePasskeys();
    let opened: Promise<unknown> | undefined;
    await otherPrisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await holdSignIn(tx, signInId);
      await tx.passkey.deleteMany({ where: { signInId } });
      opened = auth.signIn.loginById(userId, {}, signInId, passkeyId).then(
        () => 'opened',
        (error) => error,
      );
      expect(await untilBlockedBy(prisma, pid), 'nothing waited').toBe(true);
    });
    expect(await opened).toMatchObject({ errorCode: 'PASSKEY_REFUSED' });
  });

  it('leaves in the outbox every email but the old ones of these resets', async () => {
    const old = new Date(Date.now() - 8 * 24 * HOUR);
    const row = (jobId: string | null, status: string, updatedAt = old) => ({
      queueName: 'email-processing',
      eventName: 'send-transactional-email',
      payload: { to: email },
      ...(jobId && { options: { jobId } }),
      status,
      updatedAt,
    });
    await prisma.outboxEvent.createMany({
      data: [
        row('second-step-reset-1-done', 'PUBLISHED'),
        row('second-step-reset-2-notDone', 'FAILED'),
        row('second-step-reset-3-done', 'PENDING'),
        row('second-step-reset-4-done', 'PUBLISHED', new Date()),
        row('password-changed-5', 'PUBLISHED'),
        row(null, 'PUBLISHED'),
      ],
    });
    // Only the outbox is cleaned here: the rest of the database is not its.
    const only = new Proxy({} as Record<string, unknown>, {
      get: (_, model) =>
        model === 'outboxEvent'
          ? prisma.outboxEvent
          : new Proxy({}, { get: () => async () => ({ count: 0 }) }),
    });
    const retention = Object.create(
      RecordRetentionService.prototype,
    ) as RecordRetentionService;
    Object.assign(retention, {
      prisma: only,
      logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn() },
    });
    await retention.purgeExpiredRecords();

    const left = await prisma.outboxEvent.findMany({
      where: { payload: { path: ['to'], equals: email } },
      select: { options: true },
    });
    expect(
      left
        .map(({ options }) => (options as { jobId?: string } | null)?.jobId)
        .sort(),
    ).toEqual([
      'password-changed-5',
      'second-step-reset-3-done',
      'second-step-reset-4-done',
      undefined,
    ]);
  });
});
