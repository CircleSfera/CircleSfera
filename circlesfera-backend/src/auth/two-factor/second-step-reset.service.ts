import { randomBytes } from 'node:crypto';
import {
  ErrorCode,
  SECOND_STEP_RESET_CONFIRM_HOURS,
  SECOND_STEP_RESET_WAIT_HOURS,
  type SecondStepResetCheck,
  type SecondStepResetStaffCheck,
} from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AdminAction,
  NotificationType,
  type Prisma,
  type SecondStepResetState,
} from '@prisma/client';
import type { Cache } from 'cache-manager';
import {
  FIRST_SIGN_IN_ORDER,
  type SessionOwner,
  sessionSignInWhere,
} from '../../common/auth/sign-in-lookup.js';
import { toSupportedLocale } from '../../common/constants/locale.constants.js';
import { AppException } from '../../common/errors/app.exception.js';
import { AccountEmailsService } from '../../email/account-emails.service.js';
import { EmailDeliveryService } from '../../email/email-delivery.service.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { OutboxService } from '../../outbox/outbox.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../../profiles/profile-cache.js';
import { passwordMatches } from '../password.util.js';
import { PasswordChangeLimit } from '../password-change-limit.js';
import {
  notDone,
  resetEmailJob,
  writeOutcomeEmail,
} from './second-step-reset-emails.js';
import {
  endedReset,
  hashResetToken,
  holdDateTries,
  holdSignIn,
  isDay,
  isObjected,
  type NoReset,
  OBJECTION_SELECT,
  openResetWhere,
  RESET_SIGN_IN_SELECT,
  stopReset,
  whyNoMoreDates,
  whyNoPassword,
  whyNoReset,
} from './second-step-reset-rules.js';

const HOUR_MS = 60 * 60 * 1000;

/** A reset that goes on, as its person is told of it. */
export interface OpenReset {
  state: Extract<SecondStepResetState, 'UNCONFIRMED' | 'WAITING'>;
  // Until when it may be confirmed or, once it is, when it will be done.
  until: Date;
  // Whether the passkeys of the sign-in go too.
  removesPasskeys: boolean;
}

const OPEN_SELECT = {
  confirmBy: true,
  endsAt: true,
  removesPasskeys: true,
} as const;

// It waits once it has an end: one just confirmed, whose email is not on its
// way yet, is still to be confirmed.
function toOpenReset(reset: {
  confirmBy: Date;
  endsAt: Date | null;
  removesPasskeys: boolean;
}): OpenReset {
  const { confirmBy, endsAt, removesPasskeys } = reset;
  return endsAt
    ? { state: 'WAITING', until: endsAt, removesPasskeys }
    : { state: 'UNCONFIRMED', until: confirmBy, removesPasskeys };
}

// The state staff read: as its person is told of it, and out of time whether
// or not that was written down yet.
function shownState(
  reset: {
    state: SecondStepResetState;
    confirmBy: Date;
    endsAt: Date | null;
  },
  now: Date,
): SecondStepResetState {
  if (reset.state === 'WAITING') {
    return reset.endsAt ? 'WAITING' : 'UNCONFIRMED';
  }
  return reset.state === 'UNCONFIRMED' && reset.confirmBy <= now
    ? 'EXPIRED'
    : reset.state;
}

// When a wait that starts now is over.
function waitFrom(start: Date): Date {
  return new Date(start.getTime() + SECOND_STEP_RESET_WAIT_HOURS * HOUR_MS);
}

/**
 * The way back for whoever lost the authenticator app and the recovery codes
 * of a sign-in. Staff start it for one sign-in, with what they checked; its
 * person confirms it from the email of that sign-in, with their password; and
 * after a wait the second step goes off (SecondStepResetDueService). Until
 * then, anything its real person does stops it. Staff see neither the link
 * nor a code, and cannot take the second step off themselves.
 *
 * One may also remove the passkeys of the sign-in, for a person who does not
 * recognise them. Coming in with a passkey does not stop it then, but whoever
 * is in a session may object from the settings: it stops, and only another
 * member of staff may ask for it again, with its own confirmation and wait.
 * That one is not stopped from the settings.
 */
@Injectable()
export class SecondStepResetService {
  private readonly logger = new Logger(SecondStepResetService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(NotificationsService)
    private readonly notifications: NotificationsService,
    @Inject(PasswordChangeLimit)
    private readonly passwordTries: PasswordChangeLimit,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  /** The sign-ins of an account, each with the last reset it had, for staff. */
  async ofAccount(userId: string) {
    const signIns = await this.prisma.signIn.findMany({
      where: { userId },
      orderBy: FIRST_SIGN_IN_ORDER,
      select: {
        id: true,
        email: true,
        isTwoFactorEnabled: true,
        user: { select: { dateOfBirth: true } },
        profiles: { select: { username: true } },
        _count: { select: { passkeys: true } },
        secondStepResets: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            state: true,
            checks: true,
            note: true,
            createdAt: true,
            confirmBy: true,
            endsAt: true,
            endedAt: true,
            endedBy: true,
            removesPasskeys: true,
            startedBy: { select: { displayName: true } },
          },
        },
      },
    });
    // The last of each that was to remove the passkeys, newer ones or not.
    const now = new Date();
    const removals = await this.prisma.secondStepReset.findMany({
      where: { signIn: { userId }, removesPasskeys: true },
      orderBy: { createdAt: 'desc' },
      distinct: ['signInId'],
      select: { signInId: true, ...OBJECTION_SELECT },
    });
    const objected = new Set(
      removals
        .filter((reset) => isObjected(reset, now))
        .map((reset) => reset.signInId),
    );
    return signIns.map(
      ({ user, profiles, _count, secondStepResets: [last], ...signIn }) => ({
        ...signIn,
        passkeys: _count.passkeys,
        // Somebody in the account objected to removing its passkeys.
        isObjected: objected.has(signIn.id),
        usernames: profiles.map((profile) => profile.username),
        // Whether there is one to compare, never the date itself.
        hasDateOfBirth: user.dateOfBirth !== null,
        reset: last
          ? {
              ...last,
              state: shownState(last, now),
              startedBy: last.startedBy?.displayName ?? null,
            }
          : null,
      }),
    );
  }

  /**
   * Starts the reset of one sign-in of an account, and emails its person. The
   * date of birth is the one the person gave, a day (YYYY-MM-DD): neither it
   * nor the one of the account is written anywhere or said in any answer.
   */
  async start(
    adminId: string,
    userId: string,
    signInId: string,
    input: {
      dateOfBirth: string;
      checks: SecondStepResetStaffCheck[];
      note: string;
      removesPasskeys?: boolean;
    },
  ): Promise<void> {
    const removesPasskeys = input.removesPasskeys === true;
    const token = randomBytes(32).toString('hex');
    const audit = (action: AdminAction, more: object = {}) => ({
      data: {
        adminId,
        action,
        targetType: 'USER',
        targetId: userId,
        details: JSON.stringify({ signInId, ...more }),
      },
    });
    const started = await this.prisma.$transaction(async (tx) => {
      await holdDateTries(tx, userId);
      await holdSignIn(tx, signInId);
      const now = new Date();
      const signIn = await tx.signIn.findFirst({
        where: { id: signInId, userId },
        select: RESET_SIGN_IN_SELECT,
      });
      if (!signIn) throw AppException.NotFound(ErrorCode.SIGN_IN_NOT_FOUND);
      const refused = await whyNoReset(tx, signIn, now);
      if (refused) throw this.refusal(refused);
      // Without it there is nothing to compare what the person says with.
      if (!signIn.user.dateOfBirth) {
        throw this.refusal({ code: ErrorCode.SECOND_STEP_RESET_NO_BIRTH_DATE });
      }

      // One nobody confirmed in time gives its place to the new one.
      await tx.secondStepReset.updateMany({
        where: { signInId, state: 'UNCONFIRMED', confirmBy: { lte: now } },
        data: endedReset('EXPIRED', now),
      });
      if (
        await tx.secondStepReset.count({
          where: { signInId, ...openResetWhere(now) },
        })
      ) {
        throw AppException.Conflict(ErrorCode.SECOND_STEP_RESET_OPEN);
      }

      // After an objection there are two sides: another member of staff looks
      // at it again.
      const last = removesPasskeys
        ? await tx.secondStepReset.findFirst({
            where: { signInId, removesPasskeys: true },
            orderBy: { createdAt: 'desc' },
            select: OBJECTION_SELECT,
          })
        : null;
      const afterObjection = isObjected(last, now);
      if (afterObjection && last?.startedById === adminId) {
        throw AppException.Conflict(ErrorCode.SECOND_STEP_RESET_OTHER_STAFF);
      }

      // Said before the date is compared: from here right and wrong look the
      // same.
      const spent = await whyNoMoreDates(tx, userId, now);
      if (spent) throw this.refusal(spent);
      if (!isDay(signIn.user.dateOfBirth, input.dateOfBirth)) {
        await tx.adminAuditLog.create(
          audit(AdminAction.SECOND_STEP_RESET_CHECK_FAILED),
        );
        return null;
      }

      const checks: SecondStepResetCheck[] = ['DATE_OF_BIRTH', ...input.checks];
      const reset = await tx.secondStepReset.create({
        data: {
          signInId,
          checks,
          note: input.note,
          removesPasskeys,
          afterObjection,
          startedById: adminId,
          tokenHash: hashResetToken(token),
          confirmBy: new Date(
            now.getTime() + SECOND_STEP_RESET_CONFIRM_HOURS * HOUR_MS,
          ),
        },
        select: { id: true },
      });
      await tx.adminAuditLog.create(
        audit(AdminAction.SECOND_STEP_RESET_STARTED, {
          ...(removesPasskeys && { removesPasskeys }),
          ...(afterObjection && { afterObjection }),
        }),
      );
      return { id: reset.id, email: signIn.email, locale: signIn.user.locale };
    });
    // Said out of the transaction: the failed try is written, so it counts.
    if (!started) {
      throw this.refusal({ code: ErrorCode.SECOND_STEP_RESET_CHECK_FAILED });
    }

    const { id, email, locale } = started;
    await this.emailOrUndo(
      () =>
        this.emailService.sendSecondStepResetEmail(
          email,
          toSupportedLocale(locale),
          removesPasskeys ? 'askedPasskeys' : 'asked',
          { token, jobId: resetEmailJob({ id, confirmedAt: null }) },
        ),
      // Nobody can confirm it: it ends here, and staff start another.
      () =>
        this.prisma.secondStepReset.updateMany({
          where: { id, state: 'UNCONFIRMED' },
          data: endedReset('EXPIRED', new Date()),
        }),
    );
  }

  /** What the link of an email is for, or the one refusal of every other. */
  async ofLink(token: string): Promise<OpenReset> {
    const reset = await this.prisma.secondStepReset.findFirst({
      where: {
        tokenHash: hashResetToken(token),
        ...openResetWhere(new Date()),
      },
      select: OPEN_SELECT,
    });
    if (!reset) throw this.linkInvalid();
    return toOpenReset(reset);
  }

  /** The person confirms it, with the link and the password of the sign-in. */
  async confirm(token: string, password: string): Promise<OpenReset> {
    const reset = await this.prisma.secondStepReset.findFirst({
      where: {
        tokenHash: hashResetToken(token),
        state: 'UNCONFIRMED',
        confirmBy: { gt: new Date() },
      },
      select: {
        id: true,
        removesPasskeys: true,
        afterObjection: true,
        signIn: {
          select: {
            id: true,
            email: true,
            password: true,
            passwordResetRequiredAt: true,
            passwordResetByEmailAt: true,
            user: { select: { locale: true } },
            profiles: { select: { id: true } },
          },
        },
      },
    });
    if (!reset) throw this.linkInvalid();
    const { signIn, removesPasskeys, afterObjection } = reset;
    // Said before the password is looked at: it would prove nothing.
    const noPassword = whyNoPassword(signIn, new Date());
    if (noPassword) throw this.refusalToPerson(noPassword);

    // Counted on their own, for whoever has the link: a session of the sign-in
    // that keeps giving wrong passwords takes no try from them.
    const tries = `second-step-reset:${reset.id}`;
    await this.passwordTries.take(tries, ErrorCode.PASSWORD_TRIES_SPENT);
    if (!(await passwordMatches(signIn.password, password))) {
      // Not 401: there is no session here to renew.
      throw AppException.BadRequest(ErrorCode.CURRENT_PASSWORD_INCORRECT);
    }

    const confirmedAt = await this.takeConfirmation(
      reset.id,
      signIn.id,
      removesPasskeys,
    );
    if (!confirmedAt) throw this.linkInvalid();

    // Whoever did not ask for it hears of it from here: the wait starts once
    // this email is on its way, and never without it.
    const ofThis = {
      id: reset.id,
      state: 'WAITING',
      toldAt: null,
      confirmedAt,
    } as const;
    await this.emailOrUndo(
      () =>
        this.emailService.sendSecondStepResetEmail(
          signIn.email,
          toSupportedLocale(signIn.user.locale),
          removesPasskeys ? 'waitingPasskeys' : 'waiting',
          {
            token,
            jobId: resetEmailJob({ id: reset.id, confirmedAt }),
            endsAt: waitFrom(new Date()),
          },
        ),
      () =>
        this.prisma.secondStepReset.updateMany({
          where: ofThis,
          data: { state: 'UNCONFIRMED', confirmedAt: null },
        }),
    );
    const toldAt = new Date();
    const endsAt = waitFrom(toldAt);
    const { count } = await this.prisma.secondStepReset.updateMany({
      where: ofThis,
      data: { toldAt, endsAt },
    });
    // Stopped while the email was being sent.
    if (count === 0) throw this.linkInvalid();
    await this.passwordTries.clear(tries);
    await this.tellProfiles(
      signIn.profiles.map((profile) => profile.id),
      reset.id,
      { endsAt, removesPasskeys, afterObjection },
    );
    return { state: 'WAITING', until: endsAt, removesPasskeys };
  }

  /**
   * Writes that it was confirmed, and answers when, if it still goes on: a
   * password changed meanwhile stopped it. One that can no longer be done,
   * for the same reasons it is not started, ends here and its person is told.
   */
  private async takeConfirmation(
    id: string,
    signInId: string,
    removesPasskeys: boolean,
  ): Promise<Date | null> {
    let backUserId: string | null = null;
    const taken = await this.prisma.$transaction(async (tx) => {
      await holdSignIn(tx, signInId);
      const now = new Date();
      const signIn = await tx.signIn.findUnique({
        where: { id: signInId },
        select: RESET_SIGN_IN_SELECT,
      });
      if (!signIn) return null;
      const refused = await whyNoReset(tx, signIn, now, {
        evenIfOff: removesPasskeys,
      });
      const { count } = await tx.secondStepReset.updateMany({
        where: { id, state: 'UNCONFIRMED', confirmBy: { gt: now } },
        data: refused
          ? endedReset('STOPPED', now, 'NOT_ALLOWED')
          : { state: 'WAITING', confirmedAt: now },
      });
      if (count === 0) return null;
      if (!refused) {
        // With the password, as when they sign in: an account that was to be
        // deleted comes back, or it could be gone before the wait is over.
        const { count: cameBack } = await tx.user.updateMany({
          where: { id: signIn.userId, scheduledDeletionAt: { gt: now } },
          data: { isActive: true, deletedAt: null, scheduledDeletionAt: null },
        });
        backUserId = cameBack > 0 ? signIn.userId : null;
        return now;
      }
      await writeOutcomeEmail(
        tx,
        { outbox: this.outbox, emailService: this.emailService },
        notDone(removesPasskeys),
        id,
        signIn,
      );
      return null;
    });
    if (!taken) this.outbox.triggerImmediatePublish();
    if (backUserId) {
      // Its Profiles show the account active again.
      await forgetCachedProfilesOf(this.prisma, this.cache, {
        userId: backUserId,
      });
    }
    return taken;
  }

  /** The person stops it from an email: the link is enough. */
  async stopByLink(token: string): Promise<void> {
    const tokenHash = hashResetToken(token);
    if (!(await stopReset(this.prisma, { tokenHash }, 'LINK'))) {
      throw this.linkInvalid();
    }
  }

  /** The one a sign-in has open, if any, and whether its settings stop it. */
  async ofSignIn(
    signInId: string,
  ): Promise<(OpenReset & { canStop: boolean }) | null> {
    const reset = await this.prisma.secondStepReset.findFirst({
      where: { signInId, ...openResetWhere(new Date()) },
      select: { ...OPEN_SELECT, afterObjection: true },
    });
    return reset && { ...toOpenReset(reset), canStop: !reset.afterObjection };
  }

  /**
   * Whoever is in a session of that sign-in stops it from the settings. With
   * one that removes the passkeys that is an objection: the person who asked
   * for it is told, as they may be somebody else.
   */
  async stopFromSettings(session: SessionOwner): Promise<void> {
    const signIn = await this.prisma.signIn.findFirst({
      where: sessionSignInWhere(session),
      orderBy: FIRST_SIGN_IN_ORDER,
      select: { id: true },
    });
    if (!signIn) throw this.ended();
    const { id: signInId } = signIn;
    await this.prisma.$transaction(async (tx) => {
      await holdSignIn(tx, signInId);
      const open = await tx.secondStepReset.findFirst({
        where: { signInId, ...openResetWhere(new Date()) },
        select: { id: true, removesPasskeys: true, afterObjection: true },
      });
      if (open?.afterObjection) {
        throw AppException.Conflict(ErrorCode.SECOND_STEP_RESET_DECIDED);
      }
      if (!open || !(await stopReset(tx, { id: open.id }, 'SETTINGS'))) {
        throw this.ended();
      }
      if (!open.removesPasskeys) return;
      await writeOutcomeEmail(
        tx,
        { outbox: this.outbox, emailService: this.emailService },
        'objected',
        open.id,
        await tx.signIn.findUniqueOrThrow({
          where: { id: signInId },
          select: RESET_SIGN_IN_SELECT,
        }),
      );
    });
    this.outbox.triggerImmediatePublish();
  }

  /**
   * Stops one that removes the passkeys as the second step is turned on again:
   * while it is open that takes the password, so its person is back in, and
   * what they set up is not to be taken off. They are told that the passkeys
   * are still there.
   */
  async stopAsTurnedOn(
    tx: Prisma.TransactionClient,
    signInId: string,
  ): Promise<void> {
    const open = await tx.secondStepReset.findFirst({
      where: { signInId, ...openResetWhere(new Date()) },
      select: { id: true },
    });
    if (!open || !(await stopReset(tx, { id: open.id }, 'SECOND_STEP'))) return;
    await writeOutcomeEmail(
      tx,
      { outbox: this.outbox, emailService: this.emailService },
      'notDonePasskeys',
      open.id,
      await tx.signIn.findUniqueOrThrow({
        where: { id: signInId },
        select: RESET_SIGN_IN_SELECT,
      }),
    );
  }

  /** Staff stop it, whoever of them started it. */
  async stopByStaff(
    adminId: string,
    userId: string,
    resetId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const ofAccount = await tx.secondStepReset.count({
        where: { id: resetId, signIn: { userId } },
      });
      if (!ofAccount || !(await stopReset(tx, { id: resetId }, 'STAFF'))) {
        throw this.ended();
      }
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.SECOND_STEP_RESET_STOPPED,
          targetType: 'USER',
          targetId: userId,
          details: JSON.stringify({ resetId }),
        },
      });
    });
  }

  // Sends an email the reset cannot go on without. One that is not even
  // queued undoes the step, and whoever asked tries again.
  private async emailOrUndo(
    send: () => Promise<void>,
    undo: () => Promise<unknown>,
  ): Promise<void> {
    try {
      if (!this.delivery.sends) throw new Error('No emails are sent');
      await this.delivery.failingWhenUnqueued(send);
    } catch (error: unknown) {
      // Named, never its message: it may hold the address.
      this.logger.error(
        `An email of a second step reset was not queued: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      await undo();
      throw new ServiceUnavailableException('The email could not be sent');
    }
  }

  // Tells the Profiles that sign in with it, where a session may be open.
  // The email said it already: a notice that fails holds nothing back.
  private async tellProfiles(
    profileIds: string[],
    resetId: string,
    how: { endsAt: Date; removesPasskeys: boolean; afterObjection: boolean },
  ): Promise<void> {
    for (const recipientId of profileIds) {
      await this.notifications
        .create({
          recipientId,
          type: NotificationType.SYSTEM,
          notice: { key: 'second_step_reset', ...how },
          targetType: 'second_step_reset',
          targetId: resetId,
        })
        .catch((error: unknown) =>
          this.logger.error(
            `Profile ${recipientId} was not told of a second step reset: ${error instanceof Error ? error.name : 'unknown error'}`,
          ),
        );
    }
  }

  private refusal({ code, until }: NoReset) {
    return AppException.Conflict(code, undefined, until && { until });
  }

  // To the person, what is said of a password to be reset everywhere else.
  private refusalToPerson(why: NoReset) {
    return why.until
      ? this.refusal(why)
      : AppException.Conflict(ErrorCode.PASSWORD_RESET_REQUIRED);
  }

  // The same for a link that never existed, was stopped, was carried out or
  // ran out of time.
  private linkInvalid() {
    return AppException.BadRequest(ErrorCode.SECOND_STEP_RESET_LINK_INVALID);
  }

  private ended() {
    return AppException.Conflict(ErrorCode.SECOND_STEP_RESET_ENDED);
  }
}
