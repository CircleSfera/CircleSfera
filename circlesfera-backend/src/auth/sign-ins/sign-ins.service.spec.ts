import { ErrorCode } from '@circlesfera/shared';
import * as argon2 from 'argon2';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../../common/errors/app.exception.js';
import {
  NEW_SIGN_INS_PER_DAY,
  NEW_SIGN_INS_PER_HOUR,
  SignInsService,
} from './sign-ins.service.js';

describe('SignInsService', () => {
  const tx = {
    signIn: { create: vi.fn(), deleteMany: vi.fn() },
    profile: { updateMany: vi.fn() },
    // The sign-in of the session is locked, and its live tokens counted.
    $queryRaw: vi.fn(),
    refreshToken: { count: vi.fn() },
    secondStepReset: { count: vi.fn() },
  };
  // Who holds an email, asked in any case (emailEquals): a sign-in, an
  // account, or nobody.
  const emailHeldBy = { signIn: vi.fn(), user: vi.fn() };
  type Lookup = { where: { email?: unknown } };
  const prisma = {
    profile: { findMany: vi.fn(), findFirst: vi.fn() },
    signIn: { findFirst: vi.fn() },
    user: { findFirst: vi.fn() },
    $transaction: vi.fn(async (run: (t: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const email = { sendVerificationEmail: vi.fn() };
  const proofs = { assert: vi.fn(), assertStill: vi.fn() };
  const counters = new Map<string, number>();
  const cache = {
    get: vi.fn(async (key: string) => counters.get(key)),
    set: vi.fn(async (key: string, value: number) => {
      counters.set(key, value);
    }),
    del: vi.fn(),
  };
  const notices = { tellChanged: vi.fn() };
  const service = new SignInsService(
    prisma as never,
    email as never,
    proofs as never,
    cache as never,
    notices as never,
  );
  const formerSignIn = { id: 's-shared', email: 'main@example.com' };

  const session = { userId: 'u-1', signInId: 's-shared', sessionId: 'open' };
  const PASSWORD = 'Current-Password-1';
  let sessionSignIn: { id: string; email: string; password: string };
  const proof = { currentPassword: PASSWORD };
  const own = {
    profileId: 'p-2',
    email: '  Shop@Example.com ',
    password: 'New-Password-1',
  };
  const codeOf = async (run: Promise<unknown>) =>
    run.then(
      () => 'no error',
      (error: { errorCode?: string; getStatus?: () => number }) =>
        `${error.getStatus?.()} ${error.errorCode}`,
    );

  beforeEach(async () => {
    vi.clearAllMocks();
    tx.refreshToken.count.mockResolvedValue(1);
    tx.secondStepReset.count.mockResolvedValue(0);
    tx.profile.updateMany.mockResolvedValue({ count: 1 });
    counters.clear();
    sessionSignIn = {
      id: 's-shared',
      email: 'main@example.com',
      password: await argon2.hash(PASSWORD),
    };
    // A read by email asks who holds it; any other read of a sign-in is the
    // one of the session.
    prisma.signIn.findFirst.mockImplementation(async (args: Lookup) =>
      args.where.email === undefined ? sessionSignIn : emailHeldBy.signIn(),
    );
    prisma.user.findFirst.mockImplementation(async () => emailHeldBy.user());
    emailHeldBy.signIn.mockResolvedValue(null);
    emailHeldBy.user.mockResolvedValue(null);
    prisma.profile.findMany.mockResolvedValue([]);
    // The Profile shares its sign-in with another one.
    prisma.profile.findFirst.mockResolvedValue({
      id: 'p-2',
      username: 'ana.shop',
      user: { locale: 'es' },
      signInId: 's-shared',
      signIn: { ...formerSignIn, _count: { profiles: 2 } },
    });
    tx.signIn.create.mockResolvedValue({ id: 's-new' });
  });

  it.each([
    ['its own', () => service.giveOwn(session, own, proof)],
    [
      'another',
      () =>
        service.share(session, { profileId: 'p-2', signInId: 's-b' }, proof),
    ],
  ])(
    'moves no Profile to %s sign-in while support has a request open to remove the passkeys of the one it leaves',
    async (_, move) => {
      tx.secondStepReset.count.mockResolvedValue(1);
      sessionSignIn.id = 's-b';

      expect(await codeOf(move())).toBe('409 PASSKEYS_IN_QUESTION');
      expect(tx.secondStepReset.count.mock.calls[0][0].where).toMatchObject({
        signInId: 's-shared',
        removesPasskeys: true,
      });
      expect(tx.profile.updateMany).not.toHaveBeenCalled();
      expect(tx.signIn.create).not.toHaveBeenCalled();
      expect(tx.signIn.deleteMany).not.toHaveBeenCalled();
    },
  );

  it('moves no Profile that another request moved meanwhile', async () => {
    tx.profile.updateMany.mockResolvedValue({ count: 0 });

    expect(await codeOf(service.giveOwn(session, own, proof))).toBe(
      '404 SIGN_IN_NOT_FOUND',
    );
    expect(notices.tellChanged).not.toHaveBeenCalled();
  });

  describe('list', () => {
    it('says, for each Profile of the person, how it signs in', async () => {
      prisma.profile.findMany.mockResolvedValue([
        {
          id: 'p-1',
          username: 'ana',
          signIn: {
            id: 's-shared',
            email: 'main@example.com',
            emailVerified: new Date(),
            _count: { profiles: 2 },
          },
        },
        {
          id: 'p-3',
          username: 'ana.shop',
          signIn: {
            id: 's-own',
            email: 'shop@example.com',
            emailVerified: null,
            _count: { profiles: 1 },
          },
        },
      ]);

      expect(await service.list(session)).toEqual([
        {
          profileId: 'p-1',
          username: 'ana',
          signIn: {
            id: 's-shared',
            email: 'main@example.com',
            emailVerified: true,
            shared: true,
            current: true,
          },
        },
        {
          profileId: 'p-3',
          username: 'ana.shop',
          signIn: {
            id: 's-own',
            email: 'shop@example.com',
            emailVerified: false,
            shared: false,
            current: false,
          },
        },
      ]);
      // Only the Profiles of the person who asks.
      expect(prisma.profile.findMany.mock.calls[0][0].where).toEqual({
        userId: 'u-1',
      });
      // Never a password or a token.
      expect(
        Object.keys(
          prisma.profile.findMany.mock.calls[0][0].select.signIn.select,
        ),
      ).toEqual(['id', 'email', 'emailVerified', '_count']);
    });
  });

  describe('proof of who asks', () => {
    it('has to be good still when the change is written', async () => {
      const proven = { id: 's-shared', password: 'hash-then' };
      sessionSignIn = { ...sessionSignIn, id: 's-other' };
      const share = { profileId: 'p-2', signInId: 's-other' };

      for (const change of [
        () => service.giveOwn(session, own, proof),
        () => service.share(session, share, proof),
      ]) {
        proofs.assert.mockResolvedValueOnce(proven);
        proofs.assertStill.mockRejectedValueOnce(
          AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID),
        );
        expect(await codeOf(change())).toBe('400 SIGN_IN_PROOF_INVALID');
      }
      expect(proofs.assertStill.mock.calls).toEqual([
        [tx, proven],
        [tx, proven],
      ]);
      expect(tx.signIn.create).not.toHaveBeenCalled();
      expect(tx.profile.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['own', () => service.giveOwn(session, own, proof)],
      [
        'shared',
        () =>
          service.share(
            session,
            { profileId: 'p-2', signInId: 's-other' },
            proof,
          ),
      ],
    ])(
      'is asked before anything is looked at, for a sign-in that is %s',
      async (_, change) => {
        proofs.assert.mockRejectedValueOnce(
          AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID),
        );

        expect(await codeOf(change())).toBe(
          `400 ${ErrorCode.SIGN_IN_PROOF_INVALID}`,
        );
        expect(proofs.assert).toHaveBeenCalledWith(session, proof);
        expect(prisma.profile.findFirst).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );
  });

  // What a change is refused with when a new password closed the session
  // after the proof was taken; nothing is written.
  const refusedOnceClosed = async (change: () => Promise<unknown>) => {
    tx.refreshToken.count.mockResolvedValue(0);

    expect(await codeOf(change())).toBe(`409 ${ErrorCode.SESSION_NOT_KNOWN}`);
    expect(tx.$queryRaw.mock.calls[0][1]).toBe('s-shared');
    expect(tx.signIn.create).not.toHaveBeenCalled();
    expect(tx.profile.updateMany).not.toHaveBeenCalled();
  };

  it.each([
    ['its own', () => service.giveOwn(session, own, proof)],
    [
      'the shared one',
      () => {
        prisma.profile.findFirst.mockResolvedValue({
          id: 'p-2',
          username: 'ana.shop',
          user: { locale: 'es' },
          signInId: 's-own',
          signIn: { id: 's-own', email: 'shop@example.com' },
        });
        return service.share(
          session,
          { profileId: 'p-2', signInId: 's-shared' },
          proof,
        );
      },
    ],
  ])(
    'runs again when the database ends it to break a deadlock: to %s',
    async (_, change) => {
      prisma.$transaction.mockRejectedValueOnce(
        Object.assign(new Error('deadlock'), { code: 'P2034' }),
      );

      expect(await codeOf(change())).toBe('no error');
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(tx.profile.updateMany).toHaveBeenCalledTimes(1);
    },
  );

  describe('giving a Profile its own sign-in', () => {
    it('changes nothing when the session was closed meanwhile', () =>
      refusedOnceClosed(() => service.giveOwn(session, own, proof)));

    it('creates the sign-in in the account, points the Profile to it and sends the verification to the new address', async () => {
      await service.giveOwn(session, own, proof);

      const created = tx.signIn.create.mock.calls[0][0].data;
      expect(created).toMatchObject({
        userId: 'u-1',
        email: 'shop@example.com',
        verificationToken: expect.stringMatching(/^[0-9a-f]{64}$/),
        verificationTokenExpires: expect.any(Date),
      });
      // The password is stored hashed, never as typed.
      expect(created.password).toMatch(/^\$argon2/);
      expect(await argon2.verify(created.password, own.password)).toBe(true);
      // It starts plain: no second step, not verified.
      expect(created).not.toHaveProperty('isTwoFactorEnabled');
      expect(created).not.toHaveProperty('emailVerified');

      expect(tx.profile.updateMany).toHaveBeenCalledWith({
        where: { id: 'p-2', signInId: 's-shared' },
        data: { signInId: 's-new' },
      });
      expect(email.sendVerificationEmail).toHaveBeenCalledWith(
        'shop@example.com',
        created.verificationToken,
      );
      // Its public view says whether its sign-in's email is confirmed.
      expect(prisma.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        select: { username: true },
      });
    });

    it('tells the address the Profile signed in with, once it is done', async () => {
      await service.giveOwn(session, own, proof);

      expect(notices.tellChanged.mock.calls).toEqual([
        [
          expect.objectContaining(formerSignIn),
          'es',
          'profileMoved',
          'ana.shop',
        ],
      ]);
    });

    it('refuses a leaked password and creates nothing', async () => {
      expect(
        await codeOf(
          service.giveOwn(session, { ...own, password: 'Password123' }, proof),
        ),
      ).toBe('400 PASSWORD_LEAKED');
      expect(tx.signIn.create).not.toHaveBeenCalled();
    });

    it('looks for the Profile among those of the person, and answers not found for one of someone else', async () => {
      prisma.profile.findFirst.mockResolvedValue(null);

      expect(await codeOf(service.giveOwn(session, own, proof))).toBe(
        `404 ${ErrorCode.SIGN_IN_NOT_FOUND}`,
      );
      expect(prisma.profile.findFirst.mock.calls[0][0].where).toEqual({
        id: 'p-2',
        userId: 'u-1',
      });
      expect(tx.signIn.create).not.toHaveBeenCalled();
    });

    it.each([
      ['uses a sign-in no other Profile uses', { _count: { profiles: 1 } }],
      ['has no sign-in', null],
    ])('refuses a Profile that %s', async (_case, signIn) => {
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-2', signIn });

      expect(await codeOf(service.giveOwn(session, own, proof))).toBe(
        `409 ${ErrorCode.SIGN_IN_ALREADY_OWN}`,
      );
      expect(tx.signIn.create).not.toHaveBeenCalled();
    });

    it.each([
      ['a sign-in', 'signIn'],
      ['an account', 'user'],
    ] as const)(
      'refuses an email that %s already holds, in any case, without saying whose',
      async (_case, holder) => {
        emailHeldBy[holder].mockResolvedValue({ id: 'someone' });

        const run = service.giveOwn(session, own, proof);
        expect(await codeOf(run)).toBe(`409 ${ErrorCode.SIGN_IN_EMAIL_TAKEN}`);
        await run.catch((error: { details?: unknown }) => {
          expect(error.details).toBeUndefined();
        });
        // Both tables, by the email in its one form, matched in any case.
        const byEmail = {
          where: { email: { in: ['shop@example.com'], mode: 'insensitive' } },
          select: { id: true },
        };
        expect(prisma.signIn.findFirst).toHaveBeenCalledWith(byEmail);
        expect(prisma.user.findFirst).toHaveBeenCalledWith(byEmail);
        expect(tx.signIn.create).not.toHaveBeenCalled();
        expect(email.sendVerificationEmail).not.toHaveBeenCalled();
      },
    );

    // A unique violation as the Postgres adapter reports it.
    const uniqueViolation = (index: string) =>
      Object.assign(new Error('unique'), {
        code: 'P2002',
        meta: {
          driverAdapterError: {
            cause: { kind: 'UniqueConstraintViolation', constraint: { index } },
          },
        },
      });

    it('answers email taken when another request took the address a moment before', async () => {
      tx.signIn.create.mockRejectedValueOnce(
        uniqueViolation('sign_ins_email_key'),
      );

      expect(await codeOf(service.giveOwn(session, own, proof))).toBe(
        `409 ${ErrorCode.SIGN_IN_EMAIL_TAKEN}`,
      );
      expect(email.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('does not take a unique violation on another column for a taken address', async () => {
      const clash = uniqueViolation('sign_ins_verificationToken_key');
      tx.signIn.create.mockRejectedValueOnce(clash);

      await expect(service.giveOwn(session, own, proof)).rejects.toBe(clash);
      expect(email.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('does not take any other failure of the database for a taken address', async () => {
      const down = new Error('connection lost');
      tx.signIn.create.mockRejectedValueOnce(down);

      await expect(service.giveOwn(session, own, proof)).rejects.toBe(down);
      expect(email.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('lets one new sign-in through an hour and five a day, and says when to try again', async () => {
      expect(NEW_SIGN_INS_PER_HOUR).toBe(1);
      expect(NEW_SIGN_INS_PER_DAY).toBe(5);

      await service.giveOwn(session, own, proof);
      const second = service.giveOwn(session, own, proof);
      expect(await codeOf(second)).toBe(
        `429 ${ErrorCode.SIGN_IN_LIMIT_REACHED}`,
      );
      await second.catch((error: { details?: unknown }) => {
        expect(error.details).toEqual({ retryAfterSeconds: 3600 });
      });
      expect(tx.signIn.create).toHaveBeenCalledTimes(1);

      // An hour later, with five already made that day.
      counters.set('sign-ins:new:hour:u-1', 0);
      counters.set('sign-ins:new:day:u-1', 5);
      const sixth = service.giveOwn(session, own, proof);
      expect(await codeOf(sixth)).toBe(
        `429 ${ErrorCode.SIGN_IN_LIMIT_REACHED}`,
      );
      await sixth.catch((error: { details?: unknown }) => {
        expect(error.details).toEqual({ retryAfterSeconds: 86400 });
      });
    });

    it('counts a sign-in per person, and only when it was made', async () => {
      emailHeldBy.signIn.mockResolvedValueOnce({ id: 'someone' });
      await service.giveOwn(session, own, proof).catch(() => undefined);
      expect(counters.size).toBe(0);

      await service.giveOwn(session, own, proof);
      expect(counters.get('sign-ins:new:hour:u-1')).toBe(1);
      expect(counters.get('sign-ins:new:day:u-1')).toBe(1);
    });
  });

  describe('going back to sharing', () => {
    const back = { profileId: 'p-2', signInId: 's-shared' };
    beforeEach(() => {
      prisma.profile.findFirst.mockResolvedValue({
        id: 'p-2',
        username: 'ana.shop',
        user: { locale: 'es' },
        signInId: 's-own',
        signIn: { id: 's-own', email: 'shop@example.com' },
      });
    });

    it('changes nothing when the session was closed meanwhile', () =>
      refusedOnceClosed(() => service.share(session, back, proof)));

    it('tells the address the Profile signed in with, once it is done', async () => {
      await service.share(session, back, proof);

      expect(notices.tellChanged.mock.calls).toEqual([
        [
          { id: 's-own', email: 'shop@example.com' },
          'es',
          'profileMoved',
          'ana.shop',
        ],
      ]);
    });

    it('points the Profile to the sign-in chosen and removes the one left with no Profile', async () => {
      await service.share(session, back, proof);

      expect(tx.profile.updateMany).toHaveBeenCalledWith({
        where: { id: 'p-2', signInId: 's-own' },
        data: { signInId: 's-shared' },
      });
      // Removed only inside the account, and only if no Profile uses it.
      expect(tx.signIn.deleteMany).toHaveBeenCalledWith({
        where: { id: 's-own', userId: 'u-1', profiles: { none: {} } },
      });
      // Its public view says whether its sign-in's email is confirmed.
      expect(prisma.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        select: { username: true },
      });
    });

    it('looks for the sign-in chosen inside the account: one of someone else is not found', async () => {
      prisma.signIn.findFirst.mockResolvedValueOnce(null);

      expect(
        await codeOf(
          service.share(
            session,
            { profileId: 'p-2', signInId: 's-of-another' },
            proof,
          ),
        ),
      ).toBe(`404 ${ErrorCode.SIGN_IN_NOT_FOUND}`);
      expect(prisma.signIn.findFirst.mock.calls[0][0].where).toEqual({
        id: 's-of-another',
        userId: 'u-1',
      });
      expect(tx.profile.updateMany).not.toHaveBeenCalled();
    });

    it('answers not found for a Profile of someone else', async () => {
      prisma.profile.findFirst.mockResolvedValue(null);

      expect(await codeOf(service.share(session, back, proof))).toBe(
        `404 ${ErrorCode.SIGN_IN_NOT_FOUND}`,
      );
      expect(tx.profile.updateMany).not.toHaveBeenCalled();
    });

    it('changes nothing when the Profile already uses that sign-in', async () => {
      prisma.profile.findFirst.mockResolvedValue({
        id: 'p-2',
        signInId: 's-shared',
      });

      await service.share(session, back, proof);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.signIn.deleteMany).not.toHaveBeenCalled();
    });
  });
});
