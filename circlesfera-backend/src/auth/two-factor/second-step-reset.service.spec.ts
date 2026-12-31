import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import { hashPassword } from '../password.util.js';
import {
  PASSWORD_CHANGE_TRIES_PER_WINDOW,
  PasswordChangeLimit,
} from '../password-change-limit.js';
import { SecondStepResetService } from './second-step-reset.service.js';
import { hashResetToken } from './second-step-reset-rules.js';

const PASSWORD = 'SignInPassword1!';
const NOW = new Date('2027-03-01T10:00:00.000Z');
const DAY_LATER = new Date('2027-03-02T10:00:00.000Z');
const THREE_DAYS_LATER = new Date('2027-03-04T10:00:00.000Z');
const OPEN = {
  OR: [{ state: 'UNCONFIRMED', confirmBy: { gt: NOW } }, { state: 'WAITING' }],
};
const INPUT = {
  dateOfBirth: '1990-01-15',
  checks: ['LAST_PAYMENT'] as 'LAST_PAYMENT'[],
  note: 'Said the plan paid in January',
};
const linkInvalid = {
  status: 400,
  errorCode: 'SECOND_STEP_RESET_LINK_INVALID',
};
const ended = { status: 409, errorCode: 'SECOND_STEP_RESET_ENDED' };

describe('SecondStepResetService', () => {
  let service: SecondStepResetService;
  let redis: FakeRedis;
  let password: string;
  // Writes of a transaction are only taken through its own client.
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    signIn: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    adminIdentity: { count: vi.fn() },
    adminAuditLog: { create: vi.fn(), findMany: vi.fn() },
    user: { updateMany: vi.fn() },
    secondStepReset: {
      count: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (run: (client: unknown) => unknown) => run(tx)),
    signIn: { findMany: vi.fn(), findFirst: vi.fn() },
    profile: { findMany: vi.fn() },
    secondStepReset: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const mail = { to: 'own@example.com', subject: 's', html: 'h' };
  const email = {
    sends: true,
    failingWhenUnqueued: vi.fn((act: () => Promise<unknown>) => act()),
    sendSecondStepResetEmail: vi.fn(),
    secondStepResetOutcomeMail: vi.fn(() => mail),
  };
  const outbox = { enqueue: vi.fn(), triggerImmediatePublish: vi.fn() };
  const notifications = { create: vi.fn() };
  const cache = { del: vi.fn() };
  let logged: ReturnType<typeof vi.spyOn>;

  const usable = { id: 'p-1', isAccountBanned: false, suspendedUntil: null };
  const signIn = (over: object = {}) => ({
    id: 'sign-in-1',
    userId: 'u-1',
    email: 'own@example.com',
    isTwoFactorEnabled: true,
    passwordResetRequiredAt: null,
    passwordResetByEmailAt: null,
    profiles: [usable],
    ...over,
    user: {
      email: 'Account@example.com',
      signIns: [{ email: 'own@example.com' }, { email: 'shop@example.com' }],
      dateOfBirth: new Date('1990-01-15'),
      locale: 'en',
      isActive: true,
      isRootBanned: false,
      deactivatedAt: null,
      deletedAt: null,
      scheduledDeletionAt: null,
      ...(over as { user?: object }).user,
    },
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    password ??= await hashPassword(PASSWORD);
    redis = new FakeRedis();
    email.sends = true;
    tx.signIn.findFirst.mockResolvedValue(signIn());
    tx.signIn.findUnique.mockResolvedValue(signIn());
    tx.adminIdentity.count.mockResolvedValue(0);
    tx.adminAuditLog.findMany.mockResolvedValue([]);
    tx.signIn.findUniqueOrThrow.mockResolvedValue(signIn());
    tx.user.updateMany.mockResolvedValue({ count: 0 });
    prisma.profile.findMany.mockResolvedValue([{ username: 'ana' }]);
    tx.secondStepReset.count.mockResolvedValue(0);
    tx.secondStepReset.findFirst.mockResolvedValue(null);
    prisma.secondStepReset.findMany.mockResolvedValue([]);
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 1 });
    tx.secondStepReset.create.mockResolvedValue({ id: 'reset-1' });
    prisma.secondStepReset.updateMany.mockResolvedValue({ count: 1 });
    email.sendSecondStepResetEmail.mockResolvedValue(undefined);
    notifications.create.mockResolvedValue(undefined);
    service = new SecondStepResetService(
      prisma as never,
      email as never,
      notifications as never,
      new PasswordChangeLimit(redis as never),
      outbox as never,
      cache as never,
    );
    return () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    };
  });

  describe('started by staff', () => {
    const start = (
      over: Partial<typeof INPUT & { removesPasskeys: boolean }> = {},
    ) => service.start('admin-1', 'u-1', 'sign-in-1', { ...INPUT, ...over });
    const wrong = () => start({ dateOfBirth: '1990-01-16' });

    it('is kept with what was checked, for a day, and the link is found by its hash only', async () => {
      await expect(start()).resolves.toBeUndefined();

      const [to, locale, step, { token, jobId }] =
        email.sendSecondStepResetEmail.mock.calls[0];
      expect([to, locale, step]).toEqual(['own@example.com', 'en', 'asked']);
      expect(jobId).toBe('second-step-reset-reset-1-asked');
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(tx.secondStepReset.create.mock.calls).toEqual([
        [
          {
            data: {
              signInId: 'sign-in-1',
              // The date of birth among them: the server compared it.
              checks: ['DATE_OF_BIRTH', 'LAST_PAYMENT'],
              note: INPUT.note,
              removesPasskeys: false,
              afterObjection: false,
              startedById: 'admin-1',
              tokenHash: hashResetToken(token),
              confirmBy: DAY_LATER,
            },
            select: { id: true },
          },
        ],
      ]);
      expect(hashResetToken(token)).not.toBe(token);
      // Of that account only, held before anything is read.
      expect(tx.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'sign-in-1', userId: 'u-1' } }),
      );
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.signIn.findFirst.mock.invocationCallOrder[0],
      );
    });

    it('is written in the audit log, without the note, the checks or the link', async () => {
      await start();

      expect(tx.adminAuditLog.create.mock.calls).toEqual([
        [
          {
            data: {
              adminId: 'admin-1',
              action: 'SECOND_STEP_RESET_STARTED',
              targetType: 'USER',
              targetId: 'u-1',
              details: '{"signInId":"sign-in-1"}',
            },
          },
        ],
      ]);
    });

    // The last one that was to remove the passkeys, as it ended.
    const removal = (over: object = {}) =>
      tx.secondStepReset.findFirst.mockResolvedValue({
        state: 'STOPPED',
        endedBy: 'SETTINGS',
        afterObjection: false,
        startedById: 'admin-1',
        createdAt: NOW,
        ...over,
      });
    const kept = () => tx.secondStepReset.create.mock.calls[0][0].data;

    it('removes the passkeys too when staff say so, and the email and the audit log say it', async () => {
      await start({ removesPasskeys: true });

      expect(kept()).toMatchObject({
        removesPasskeys: true,
        afterObjection: false,
      });
      expect(email.sendSecondStepResetEmail.mock.calls[0][2]).toBe(
        'askedPasskeys',
      );
      expect(tx.adminAuditLog.create.mock.calls[0][0].data.details).toBe(
        '{"signInId":"sign-in-1","removesPasskeys":true}',
      );
      expect(tx.secondStepReset.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { signInId: 'sign-in-1', removesPasskeys: true },
          orderBy: { createdAt: 'desc' },
        }),
      );
    });

    it('is started for an account that is to be deleted and can still come back, only to remove its passkeys', async () => {
      const user = {
        isActive: false,
        deletedAt: NOW,
        scheduledDeletionAt: DAY_LATER,
      };
      tx.signIn.findFirst.mockResolvedValue(signIn({ user }));
      await start({ removesPasskeys: true });
      expect(kept()).toMatchObject({ removesPasskeys: true });

      tx.secondStepReset.create.mockClear();
      await expect(start()).rejects.toMatchObject({
        errorCode: 'SECOND_STEP_RESET_ACCOUNT',
      });
      tx.signIn.findFirst.mockResolvedValue(
        signIn({ user: { ...user, scheduledDeletionAt: NOW } }),
      );
      await expect(start({ removesPasskeys: true })).rejects.toMatchObject({
        errorCode: 'SECOND_STEP_RESET_ACCOUNT',
      });
      expect(tx.secondStepReset.create).not.toHaveBeenCalled();
    });

    it.each([
      ['it was stopped in a session', {}],
      [
        'it was stopped less than ninety days ago, though asked for before',
        {
          createdAt: new Date('2026-11-29T10:00:00.000Z'),
          endedAt: new Date('2026-12-02T10:00:00.000Z'),
        },
      ],
      [
        'it was asked for after an objection, and nobody confirmed it',
        { state: 'EXPIRED', endedBy: null, afterObjection: true },
      ],
    ])(
      'is not asked for again by the same member of staff when %s, but by another it is',
      async (_, last) => {
        removal(last);
        await expect(start({ removesPasskeys: true })).rejects.toMatchObject({
          status: 409,
          errorCode: 'SECOND_STEP_RESET_OTHER_STAFF',
        });
        expect(tx.secondStepReset.create).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();

        removal({ ...last, startedById: 'admin-2' });
        await start({ removesPasskeys: true });
        expect(kept()).toMatchObject({ afterObjection: true });
        expect(tx.adminAuditLog.create.mock.calls[0][0].data.details).toBe(
          '{"signInId":"sign-in-1","removesPasskeys":true,"afterObjection":true}',
        );
      },
    );

    it.each([
      ['it was done', { state: 'DONE', endedBy: null, afterObjection: true }],
      ['its person stopped it from the email', { endedBy: 'LINK' }],
      ['nobody confirmed it', { state: 'EXPIRED', endedBy: null }],
      ['its person came in with the second step', { endedBy: 'SECOND_STEP' }],
      [
        'it was long ago',
        {
          createdAt: new Date('2026-11-29T10:00:00.000Z'),
          endedAt: new Date('2026-12-01T10:00:00.000Z'),
        },
      ],
    ])('is no objection that %s', async (_, last) => {
      removal(last);
      await start({ removesPasskeys: true });
      expect(kept()).toMatchObject({ afterObjection: false });
    });

    it('is asked for without the passkeys by anybody, whatever was objected to', async () => {
      removal();
      await start();
      expect(kept()).toMatchObject({
        removesPasskeys: false,
        afterObjection: false,
      });
    });

    const refused = async (found: object | null, refusal: object) => {
      tx.signIn.findFirst.mockResolvedValue(found);

      await expect(start()).rejects.toMatchObject(refusal);
      expect(tx.secondStepReset.create).not.toHaveBeenCalled();
      expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
      expect(email.sendSecondStepResetEmail).not.toHaveBeenCalled();
    };

    it('is refused for a sign-in of another account, without a second step, or whose password has to be reset', async () => {
      await refused(null, { status: 404, errorCode: 'SIGN_IN_NOT_FOUND' });
      await refused(signIn({ isTwoFactorEnabled: false }), {
        status: 409,
        errorCode: 'SECOND_STEP_RESET_NOT_ON',
      });
      await refused(signIn({ passwordResetRequiredAt: NOW }), {
        status: 409,
        errorCode: 'SECOND_STEP_RESET_PASSWORD_FIRST',
      });
    });

    it('is refused for an account without a date of birth: there is nothing to compare', async () => {
      await refused(signIn({ user: { dateOfBirth: null } }), {
        status: 409,
        errorCode: 'SECOND_STEP_RESET_NO_BIRTH_DATE',
      });
    });

    it('is refused with another date of birth: only that a check failed is written, and neither date', async () => {
      const refusal = await wrong().catch((error: unknown) => error);

      expect(refusal).toMatchObject({
        status: 409,
        errorCode: 'SECOND_STEP_RESET_CHECK_FAILED',
      });
      expect(tx.secondStepReset.create).not.toHaveBeenCalled();
      expect(email.sendSecondStepResetEmail).not.toHaveBeenCalled();
      expect(tx.adminAuditLog.create.mock.calls).toEqual([
        [
          {
            data: {
              adminId: 'admin-1',
              action: 'SECOND_STEP_RESET_CHECK_FAILED',
              targetType: 'USER',
              targetId: 'u-1',
              details: '{"signInId":"sign-in-1"}',
            },
          },
        ],
      ]);
      // Given back by the transaction, which keeps what it wrote: a refusal
      // thrown inside it would undo it.
      await expect(
        prisma.$transaction.mock.results[0].value,
      ).resolves.toBeNull();
      expect(
        JSON.stringify([
          refusal,
          String(refusal),
          tx.adminAuditLog.create.mock.calls,
          logged.mock.calls,
        ]),
      ).not.toContain('1990');
    });

    it.each(['1990-01-15T00:00:00.000Z', '1990-01-15T23:30:00.000Z'])(
      'compares the day the account has, at whatever time and wherever the server is: %s',
      async (kept) => {
        const zone = process.env.TZ;
        tx.signIn.findFirst.mockResolvedValue(
          signIn({ user: { dateOfBirth: new Date(kept) } }),
        );
        for (const at of ['America/Los_Angeles', 'Pacific/Auckland']) {
          process.env.TZ = at;
          await start();
        }
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
        expect(tx.secondStepReset.create).toHaveBeenCalledTimes(2);
      },
    );

    it('compares no other date after three wrong ones in a day, right or wrong, and says until when', async () => {
      const failed = ['09:00', '03:00', '01:30'].map((at) => ({
        createdAt: new Date(`2027-03-01T${at}:00.000Z`),
      }));
      tx.adminAuditLog.findMany.mockResolvedValue(failed.slice(0, 2));
      await start();
      expect(tx.secondStepReset.create).toHaveBeenCalledTimes(1);

      tx.adminAuditLog.findMany.mockResolvedValue(failed);
      const refusals = [
        await start().catch((error: unknown) => error),
        await wrong().catch((error: unknown) => error),
      ];
      expect(refusals[0]).toMatchObject({
        status: 409,
        errorCode: 'SECOND_STEP_RESET_CHECKS_SPENT',
        details: { until: new Date('2027-03-02T01:30:00.000Z') },
      });
      expect(refusals[1]).toEqual(refusals[0]);
      expect(tx.secondStepReset.create).toHaveBeenCalledTimes(1);
      // Of the account, by whoever on staff, in the last day.
      expect(tx.adminAuditLog.findMany).toHaveBeenLastCalledWith({
        where: {
          action: 'SECOND_STEP_RESET_CHECK_FAILED',
          targetId: 'u-1',
          createdAt: { gt: new Date('2027-02-28T10:00:00.000Z') },
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: { createdAt: true },
      });
      // Counted once the other tries at the account are over.
      expect(tx.$executeRaw.mock.calls[0].slice(1)).toContain('u-1');
      expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.$queryRaw.mock.invocationCallOrder[0],
      );
    });

    it('is refused for a week after the password was reset by email, and says until when', async () => {
      // Nine tenths of a second short of the week.
      const until = new Date(NOW.getTime() + 900);
      await refused(
        signIn({
          passwordResetByEmailAt: new Date('2027-02-22T10:00:00.900Z'),
        }),
        {
          status: 409,
          errorCode: 'SECOND_STEP_RESET_PASSWORD_RECENT',
          details: { until },
        },
      );

      tx.signIn.findFirst.mockResolvedValue(
        signIn({
          passwordResetByEmailAt: new Date('2027-02-22T10:00:00.000Z'),
        }),
      );
      await start();
      expect(tx.secondStepReset.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      { user: { isRootBanned: true } },
      { user: { deletedAt: NOW } },
      { user: { scheduledDeletionAt: DAY_LATER } },
      { user: { isActive: false } },
      { profiles: [] },
      { profiles: [{ ...usable, isAccountBanned: true }] },
      { profiles: [{ ...usable, suspendedUntil: DAY_LATER }] },
    ])('is refused for an account not in good standing: %j', async (over) => {
      await refused(signIn(over), {
        status: 409,
        errorCode: 'SECOND_STEP_RESET_ACCOUNT',
      });
    });

    it('is taken for an account its own person put aside', async () => {
      tx.signIn.findFirst.mockResolvedValue(
        signIn({ user: { isActive: false, deactivatedAt: NOW } }),
      );

      await start();
      expect(tx.secondStepReset.create).toHaveBeenCalledTimes(1);
    });

    it('is refused for whoever has staff access, by the account or by any email they sign in with', async () => {
      tx.adminIdentity.count.mockResolvedValue(1);

      await expect(start()).rejects.toMatchObject({
        status: 409,
        errorCode: 'SECOND_STEP_RESET_STAFF',
      });
      expect(tx.adminIdentity.count).toHaveBeenCalledWith({
        where: {
          status: 'ACTIVE',
          OR: [
            { linkedUserId: 'u-1' },
            {
              email: {
                in: [
                  'account@example.com',
                  'own@example.com',
                  'shop@example.com',
                ],
                mode: 'insensitive',
              },
            },
          ],
        },
      });
      expect(tx.secondStepReset.create).not.toHaveBeenCalled();
    });

    it('is refused while another goes on, once those out of time are ended', async () => {
      tx.secondStepReset.count.mockResolvedValue(1);

      await expect(start()).rejects.toMatchObject({
        status: 409,
        errorCode: 'SECOND_STEP_RESET_OPEN',
      });
      expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: {
              signInId: 'sign-in-1',
              state: 'UNCONFIRMED',
              confirmBy: { lte: NOW },
            },
            data: {
              state: 'EXPIRED',
              endedAt: NOW,
              endedBy: null,
              tokenHash: null,
            },
          },
        ],
      ]);
      expect(tx.secondStepReset.count).toHaveBeenCalledWith({
        where: { signInId: 'sign-in-1', ...OPEN },
      });
      expect(tx.secondStepReset.create).not.toHaveBeenCalled();
    });

    it.each([
      [new TypeError('to own@example.com'), 'TypeError'],
      ['down', 'unknown error'],
    ])(
      'ends at once when its email cannot be sent, and the log names no address',
      async (failure, named) => {
        email.sendSecondStepResetEmail.mockRejectedValue(failure);

        await expect(start()).rejects.toMatchObject({ status: 503 });
        expect(prisma.secondStepReset.updateMany.mock.calls).toEqual([
          [
            {
              where: { id: 'reset-1', state: 'UNCONFIRMED' },
              data: {
                state: 'EXPIRED',
                endedAt: NOW,
                endedBy: null,
                tokenHash: null,
              },
            },
          ],
        ]);
        expect(logged.mock.calls).toEqual([
          [`An email of a second step reset was not queued: ${named}`],
        ]);
      },
    );

    it('is not started by a server that sends no emails', async () => {
      email.sends = false;

      await expect(start()).rejects.toMatchObject({ status: 503 });
      expect(prisma.secondStepReset.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'EXPIRED' }),
        }),
      );
    });
  });

  describe('its link', () => {
    it.each([
      // To be confirmed, or just confirmed and its person not told yet.
      [
        { confirmBy: DAY_LATER, endsAt: null, removesPasskeys: false },
        { state: 'UNCONFIRMED', until: DAY_LATER, removesPasskeys: false },
      ],
      [
        {
          confirmBy: DAY_LATER,
          endsAt: THREE_DAYS_LATER,
          removesPasskeys: true,
        },
        { state: 'WAITING', until: THREE_DAYS_LATER, removesPasskeys: true },
      ],
    ])('says what it is for and until when, never whose', async (row, said) => {
      prisma.secondStepReset.findFirst.mockResolvedValue(row);

      await expect(service.ofLink('the-token')).resolves.toEqual(said);
      expect(prisma.secondStepReset.findFirst).toHaveBeenCalledWith({
        where: { tokenHash: hashResetToken('the-token'), ...OPEN },
        select: { confirmBy: true, endsAt: true, removesPasskeys: true },
      });
    });

    it('gets one same answer in every place when it is unknown, used or old', async () => {
      prisma.secondStepReset.findFirst.mockResolvedValue(null);
      prisma.secondStepReset.updateMany.mockResolvedValue({ count: 0 });

      const answers = await Promise.all(
        [
          service.ofLink('t'),
          service.confirm('t', PASSWORD),
          service.stopByLink('t'),
        ].map((asked) => asked.catch((error) => error)),
      );
      for (const answer of answers) {
        expect(answer).toMatchObject(linkInvalid);
        expect(answer.getResponse()).toEqual(answers[0].getResponse());
      }
      // No try of a password is counted for it.
      expect(redis.keys()).toEqual([]);
    });

    it('stops it, confirmed or not, and asks for no password', async () => {
      await service.stopByLink('the-token');

      expect(prisma.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: { tokenHash: hashResetToken('the-token'), ...OPEN },
            data: {
              state: 'STOPPED',
              endedAt: NOW,
              endedBy: 'LINK',
              tokenHash: null,
            },
          },
        ],
      ]);
    });
  });

  describe('confirmed by its person', () => {
    const confirm = (given = PASSWORD) => service.confirm('the-token', given);
    const found = (over: object = {}) =>
      prisma.secondStepReset.findFirst.mockResolvedValue({
        id: 'reset-1',
        signIn: {
          id: 'sign-in-1',
          email: 'own@example.com',
          password,
          passwordResetRequiredAt: null,
          passwordResetByEmailAt: null,
          user: { locale: 'es' },
          profiles: [{ id: 'p-1' }, { id: 'p-2' }],
          ...over,
        },
      });
    // Just confirmed, by this one, and its person not told yet.
    const justConfirmed = {
      id: 'reset-1',
      state: 'WAITING',
      toldAt: null,
      confirmedAt: NOW,
    };
    beforeEach(() => {
      found();
    });

    it('waits three days from when its email is on its way, only if it was still to be confirmed', async () => {
      const told = new Date(NOW.getTime() + 90_000);
      const over = new Date(THREE_DAYS_LATER.getTime() + 90_000);
      email.sendSecondStepResetEmail.mockImplementation(async () => {
        vi.setSystemTime(told);
      });
      await expect(confirm()).resolves.toEqual({
        state: 'WAITING',
        until: over,
      });

      expect(prisma.secondStepReset.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tokenHash: hashResetToken('the-token'),
            state: 'UNCONFIRMED',
            confirmBy: { gt: NOW },
          },
        }),
      );
      // Confirmed first, with no end yet, holding its sign-in.
      expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: {
              id: 'reset-1',
              state: 'UNCONFIRMED',
              confirmBy: { gt: NOW },
            },
            data: { state: 'WAITING', confirmedAt: NOW },
          },
        ],
      ]);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.signIn.findUnique.mock.invocationCallOrder[0],
      );
      expect(prisma.secondStepReset.updateMany.mock.calls).toEqual([
        [{ where: justConfirmed, data: { toldAt: told, endsAt: over } }],
      ]);
      // Its tries are given back.
      expect(redis.keys()).toEqual([]);
    });

    it('is told by email with when and the link that stops it, and to the Profiles of the sign-in', async () => {
      await confirm();

      expect(email.sendSecondStepResetEmail.mock.calls).toEqual([
        [
          'own@example.com',
          'es',
          'waiting',
          {
            token: 'the-token',
            // Of this confirmation: the queue takes a name once.
            jobId: `second-step-reset-reset-1-${NOW.getTime()}`,
            endsAt: THREE_DAYS_LATER,
          },
        ],
      ]);
      expect(notifications.create.mock.calls).toEqual(
        ['p-1', 'p-2'].map((recipientId) => [
          {
            recipientId,
            type: 'SYSTEM',
            notice: { key: 'second_step_reset', endsAt: THREE_DAYS_LATER },
            targetType: 'second_step_reset',
            targetId: 'reset-1',
          },
        ]),
      );
    });

    it('says that the passkeys go too, and to the Profiles that support went on', async () => {
      prisma.secondStepReset.findFirst.mockResolvedValue({
        ...(await prisma.secondStepReset.findFirst()),
        removesPasskeys: true,
        afterObjection: true,
      });
      // Its second step went off meanwhile: the passkeys are still there.
      tx.signIn.findUnique.mockResolvedValue(
        signIn({ isTwoFactorEnabled: false }),
      );

      await expect(confirm()).resolves.toMatchObject({ removesPasskeys: true });
      expect(email.sendSecondStepResetEmail.mock.calls[0][2]).toBe(
        'waitingPasskeys',
      );
      expect(notifications.create.mock.calls[0][0].notice).toEqual({
        key: 'second_step_reset',
        endsAt: THREE_DAYS_LATER,
        removesPasskeys: true,
        afterObjection: true,
      });
    });

    it('brings back an account that was to be deleted, before its passkeys are removed', async () => {
      await confirm();
      expect(cache.del).not.toHaveBeenCalled();

      prisma.secondStepReset.findFirst.mockResolvedValue({
        ...(await prisma.secondStepReset.findFirst()),
        removesPasskeys: true,
      });
      tx.signIn.findUnique.mockResolvedValue(
        signIn({
          user: {
            isActive: false,
            deletedAt: NOW,
            scheduledDeletionAt: DAY_LATER,
          },
        }),
      );
      tx.user.updateMany.mockResolvedValue({ count: 1 });

      await expect(confirm()).resolves.toMatchObject({ state: 'WAITING' });
      expect(tx.user.updateMany).toHaveBeenLastCalledWith({
        // Not one that staff erase at this moment.
        where: { id: 'u-1', scheduledDeletionAt: { gt: NOW } },
        data: { isActive: true, deletedAt: null, scheduledDeletionAt: null },
      });
      expect(cache.del).toHaveBeenCalled();
    });

    it('has tries of its own, whatever wrong passwords a session gives', async () => {
      const ofSession = new PasswordChangeLimit(redis as never);
      for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
        await ofSession.take('sign-in-1');
      }

      await expect(confirm()).resolves.toMatchObject({ state: 'WAITING' });
    });

    it('goes on when a Profile cannot be told in the app', async () => {
      notifications.create
        .mockRejectedValueOnce(new TypeError('x'))
        .mockRejectedValueOnce('x');

      await expect(confirm()).resolves.toMatchObject({ state: 'WAITING' });
      expect(logged.mock.calls).toEqual([
        ['Profile p-1 was not told of a second step reset: TypeError'],
        ['Profile p-2 was not told of a second step reset: unknown error'],
      ]);
    });

    it('does not start to wait when its email cannot be sent', async () => {
      email.sendSecondStepResetEmail.mockRejectedValue(new Error('down'));

      await expect(confirm()).rejects.toMatchObject({ status: 503 });
      expect(prisma.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: justConfirmed,
            data: { state: 'UNCONFIRMED', confirmedAt: null },
          },
        ],
      ]);
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('does not wait when it was stopped while its email was being sent', async () => {
      prisma.secondStepReset.updateMany.mockResolvedValue({ count: 0 });

      await expect(confirm()).rejects.toMatchObject(linkInvalid);
      expect(notifications.create).not.toHaveBeenCalled();
    });

    it('is not taken with a wrong password, and only a few are tried', async () => {
      for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
        await expect(confirm('AnotherPassword1!')).rejects.toMatchObject({
          status: 400,
          errorCode: 'CURRENT_PASSWORD_INCORRECT',
        });
      }

      await expect(confirm()).rejects.toMatchObject({
        status: 429,
        errorCode: 'PASSWORD_TRIES_SPENT',
      });
      expect(tx.secondStepReset.updateMany).not.toHaveBeenCalled();
      expect(email.sendSecondStepResetEmail).not.toHaveBeenCalled();
    });

    it.each([
      [
        'has to be reset',
        { passwordResetRequiredAt: NOW },
        { errorCode: 'PASSWORD_RESET_REQUIRED' },
      ],
      [
        'was reset by email a short time ago',
        { passwordResetByEmailAt: NOW },
        {
          errorCode: 'SECOND_STEP_RESET_PASSWORD_RECENT',
          details: { until: new Date('2027-03-08T10:00:00.000Z') },
        },
      ],
    ])(
      'is not taken while the password %s, which is said without trying it',
      async (_, over, refusal) => {
        found(over);

        await expect(confirm()).rejects.toMatchObject({
          status: 409,
          ...refusal,
        });
        expect(redis.keys()).toEqual([]);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('is not taken when something stopped it meanwhile, or its sign-in is gone', async () => {
      tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
      await expect(confirm()).rejects.toMatchObject(linkInvalid);
      tx.signIn.findUnique.mockResolvedValue(null);
      await expect(confirm()).rejects.toMatchObject(linkInvalid);

      expect(email.sendSecondStepResetEmail).not.toHaveBeenCalled();
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it('ends, and its person is told by email, when it can no longer be done', async () => {
      tx.adminIdentity.count.mockResolvedValue(1);

      await expect(confirm()).rejects.toMatchObject(linkInvalid);

      expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
        [
          expect.objectContaining({
            data: {
              state: 'STOPPED',
              endedAt: NOW,
              endedBy: 'NOT_ALLOWED',
              tokenHash: null,
            },
          }),
        ],
      ]);
      expect(email.secondStepResetOutcomeMail).toHaveBeenCalledWith(
        'own@example.com',
        'en',
        'notDone',
      );
      expect(outbox.enqueue.mock.calls).toEqual([
        [
          tx,
          {
            queueName: 'email-processing',
            eventName: 'send-transactional-email',
            payload: mail,
            options: { jobId: 'second-step-reset-reset-1-notDone', lifo: true },
          },
        ],
      ]);
      expect(outbox.triggerImmediatePublish).toHaveBeenCalledTimes(1);
      expect(email.sendSecondStepResetEmail).not.toHaveBeenCalled();
    });
  });

  describe('as the second step is turned on again', () => {
    const turnedOn = () => service.stopAsTurnedOn(tx as never, 'sign-in-1');

    it('stops, and its person is told that the passkeys are still there', async () => {
      tx.secondStepReset.findFirst.mockResolvedValue({ id: 'reset-1' });

      await turnedOn();

      expect(tx.secondStepReset.updateMany).toHaveBeenCalledWith({
        where: { id: 'reset-1', ...OPEN },
        data: expect.objectContaining({
          state: 'STOPPED',
          endedBy: 'SECOND_STEP',
        }),
      });
      expect(email.secondStepResetOutcomeMail).toHaveBeenCalledWith(
        'own@example.com',
        'en',
        'notDonePasskeys',
      );
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    });

    it('tells nothing when there is none, or something else ended it', async () => {
      await turnedOn();
      expect(tx.secondStepReset.updateMany).not.toHaveBeenCalled();

      tx.secondStepReset.findFirst.mockResolvedValue({ id: 'reset-1' });
      tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
      await turnedOn();
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('in the settings', () => {
    const session = { userId: 'u-1', signInId: 'sign-in-1' };

    it('is shown while it goes on', async () => {
      prisma.secondStepReset.findFirst.mockResolvedValue({
        state: 'WAITING',
        confirmBy: DAY_LATER,
        endsAt: THREE_DAYS_LATER,
        removesPasskeys: true,
        afterObjection: true,
      });

      await expect(service.ofSignIn('sign-in-1')).resolves.toEqual({
        state: 'WAITING',
        until: THREE_DAYS_LATER,
        removesPasskeys: true,
        // Support went on after an objection.
        canStop: false,
      });
      expect(prisma.secondStepReset.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { signInId: 'sign-in-1', ...OPEN } }),
      );
      prisma.secondStepReset.findFirst.mockResolvedValue(null);
      await expect(service.ofSignIn('sign-in-1')).resolves.toBeNull();
    });

    const open = (over: object = {}) => {
      prisma.signIn.findFirst.mockResolvedValue({ id: 'sign-in-1' });
      tx.secondStepReset.findFirst.mockResolvedValue({
        id: 'reset-1',
        removesPasskeys: false,
        afterObjection: false,
        ...over,
      });
    };

    it('is stopped for the sign-in of the session only', async () => {
      open();

      await service.stopFromSettings(session);

      expect(prisma.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u-1', id: 'sign-in-1' } }),
      );
      expect(tx.secondStepReset.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { signInId: 'sign-in-1', ...OPEN } }),
      );
      expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: { id: 'reset-1', ...OPEN },
            data: expect.objectContaining({
              state: 'STOPPED',
              endedBy: 'SETTINGS',
            }),
          },
        ],
      ]);
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it('tells by email, together, that somebody objected to removing the passkeys', async () => {
      open({ removesPasskeys: true });

      await service.stopFromSettings(session);

      expect(email.secondStepResetOutcomeMail.mock.calls).toEqual([
        ['own@example.com', 'en', 'objected'],
      ]);
      expect(outbox.enqueue.mock.calls).toEqual([
        [
          tx,
          expect.objectContaining({
            payload: mail,
            options: {
              jobId: 'second-step-reset-reset-1-objected',
              lifo: true,
            },
          }),
        ],
      ]);
    });

    it('is not stopped once support went on after an objection', async () => {
      open({ removesPasskeys: true, afterObjection: true });

      await expect(service.stopFromSettings(session)).rejects.toMatchObject({
        status: 409,
        errorCode: 'SECOND_STEP_RESET_DECIDED',
      });
      expect(tx.secondStepReset.updateMany).not.toHaveBeenCalled();
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it.each([
      ['none goes on', { id: 'sign-in-1' }, null],
      ['the session has no sign-in', null, null],
      ['it ended at that moment', { id: 'sign-in-1' }, { id: 'reset-1' }],
    ])('has nothing to stop when %s', async (_, found, last) => {
      prisma.signIn.findFirst.mockResolvedValue(found);
      tx.secondStepReset.findFirst.mockResolvedValue(last);
      tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.stopFromSettings(session)).rejects.toMatchObject(
        ended,
      );
    });
  });

  describe('for staff', () => {
    const stop = () => service.stopByStaff('admin-2', 'u-1', 'reset-1');

    it('is stopped and written in the audit log together', async () => {
      tx.secondStepReset.count.mockResolvedValue(1);
      await stop();

      expect(tx.secondStepReset.count).toHaveBeenCalledWith({
        where: { id: 'reset-1', signIn: { userId: 'u-1' } },
      });
      expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: { id: 'reset-1', ...OPEN },
            data: expect.objectContaining({
              state: 'STOPPED',
              endedBy: 'STAFF',
            }),
          },
        ],
      ]);
      expect(tx.adminAuditLog.create.mock.calls).toEqual([
        [
          {
            data: {
              adminId: 'admin-2',
              action: 'SECOND_STEP_RESET_STOPPED',
              targetType: 'USER',
              targetId: 'u-1',
              details: '{"resetId":"reset-1"}',
            },
          },
        ],
      ]);
    });

    it.each([
      ['it ended already', 1, 0],
      ['it is of another account', 0, 1],
    ])(
      'is not stopped, nor written down, when %s',
      async (_, ofAccount, open) => {
        tx.secondStepReset.count.mockResolvedValue(ofAccount);
        tx.secondStepReset.updateMany.mockResolvedValue({ count: open });

        await expect(stop()).rejects.toMatchObject(ended);
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
      },
    );

    it('is shown with each sign-in: who started it, what was checked and how it goes', async () => {
      const row = {
        id: 'reset-1',
        state: 'UNCONFIRMED',
        checks: INPUT.checks,
        note: INPUT.note,
        createdAt: NOW,
        confirmBy: DAY_LATER,
        endsAt: null,
        endedAt: null,
        endedBy: null,
        startedBy: { displayName: 'Ana' },
      };
      const of = (id: string, secondStepResets: object[]) => ({
        id,
        email: `${id}@example.com`,
        isTwoFactorEnabled: true,
        user: { dateOfBirth: id === 'one' ? null : NOW },
        profiles: [{ username: `of-${id}` }],
        _count: { passkeys: id === 'one' ? 2 : 0 },
        secondStepResets,
      });
      prisma.signIn.findMany.mockResolvedValue([
        of('one', [row]),
        // Out of time, though nothing wrote it down yet.
        of('two', [{ ...row, confirmBy: NOW, startedBy: null }]),
        of('three', []),
        // Confirmed: told already when it will be, and not told yet.
        of('four', [{ ...row, state: 'WAITING', endsAt: THREE_DAYS_LATER }]),
        of('five', [{ ...row, state: 'WAITING' }]),
      ]);

      const ended = {
        endedBy: 'SETTINGS',
        afterObjection: false,
        createdAt: NOW,
      };
      prisma.secondStepReset.findMany.mockResolvedValue([
        { signInId: 'one', state: 'STOPPED', ...ended },
        { signInId: 'two', state: 'DONE', ...ended },
      ]);

      const listed = await service.ofAccount('u-1');

      expect(listed.map((signIn) => signIn.reset)).toEqual([
        { ...row, startedBy: 'Ana' },
        { ...row, confirmBy: NOW, state: 'EXPIRED', startedBy: null },
        null,
        {
          ...row,
          state: 'WAITING',
          endsAt: THREE_DAYS_LATER,
          startedBy: 'Ana',
        },
        { ...row, startedBy: 'Ana' },
      ]);
      expect(listed[0]).toMatchObject({
        id: 'one',
        email: 'one@example.com',
        usernames: ['of-one'],
        isTwoFactorEnabled: true,
        hasDateOfBirth: false,
        passkeys: 2,
        isObjected: true,
      });
      expect(listed[1]).toMatchObject({ passkeys: 0, isObjected: false });
      expect(listed[2]).toMatchObject({ isObjected: false });
      expect(prisma.secondStepReset.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { signIn: { userId: 'u-1' }, removesPasskeys: true },
          orderBy: { createdAt: 'desc' },
          distinct: ['signInId'],
        }),
      );
      // Whether there is one, never which.
      expect(listed[1]).toMatchObject({ hasDateOfBirth: true });
      expect(listed[1]).not.toHaveProperty('user');
      const asked = JSON.stringify(prisma.signIn.findMany.mock.calls);
      expect(asked).not.toMatch(/tokenHash|twoFactorSecret|recoveryCode/);
    });
  });
});
