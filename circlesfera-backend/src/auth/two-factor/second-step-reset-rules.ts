import { createHash } from 'node:crypto';
import {
  ErrorCode,
  SECOND_STEP_RESET_AFTER_PASSWORD_DAYS,
  SECOND_STEP_RESET_DATE_TRIES,
  SECOND_STEP_RESET_DATE_TRIES_HOURS,
  SECOND_STEP_RESET_OBJECTION_DAYS,
} from '@circlesfera/shared';
import type {
  Prisma,
  SecondStepReset,
  SecondStepResetEnd,
  SecondStepResetState,
} from '@prisma/client';
import { AppException } from '../../common/errors/app.exception.js';
import { emailIn } from '../../common/utils/like-filter.util.js';
import {
  isProfileUsable,
  SESSION_PROFILE_SELECT,
  type SessionProfileCandidate,
} from '../services/session-profile.util.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_TRIES_MS = SECOND_STEP_RESET_DATE_TRIES_HOURS * 60 * 60 * 1000;

/** What a sign-in without its second step holds. */
export const SWITCHED_OFF = {
  isTwoFactorEnabled: false,
  twoFactorSecret: null,
} as const;

/** The token of a link as it is kept, never as the email carries it. */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The resets that still go on: to be confirmed in time, or waiting. */
export function openResetWhere(now: Date) {
  return {
    OR: [
      { state: 'UNCONFIRMED', confirmBy: { gt: now } },
      { state: 'WAITING' },
    ],
  } satisfies Prisma.SecondStepResetWhereInput;
}

/** What a reset is written as when it ends: its link says nothing any more. */
export function endedReset(
  state: Extract<SecondStepResetState, 'DONE' | 'STOPPED' | 'EXPIRED'>,
  now: Date,
  endedBy: SecondStepResetEnd | null = null,
) {
  return { state, endedAt: now, endedBy, tokenHash: null };
}

/**
 * Stops the reset a sign-in has open, if any. Called in the transaction that
 * writes what stops it, after the sign-in is written, which is the order in
 * which a reset is carried out too: of the two, the second to come finds what
 * the first one did. It is found by columns of its own row only, which the
 * database reads again if it had to wait for the other. Answers whether there
 * was one to stop.
 */
export async function stopReset(
  db: Pick<Prisma.TransactionClient, 'secondStepReset'>,
  of:
    | { id: string }
    | { signInId: string | { in: string[] }; removesPasskeys?: false }
    | { tokenHash: string },
  endedBy: SecondStepResetEnd,
): Promise<boolean> {
  const now = new Date();
  const { count } = await db.secondStepReset.updateMany({
    where: { ...of, ...openResetWhere(now) },
    data: endedReset('STOPPED', now, endedBy),
  });
  return count > 0;
}

/**
 * Stops the reset a sign-in has open as its person did not lose everything:
 * they came in with a passkey, or gave a code in a session. One that removes
 * the passkeys goes on: whoever has one that its person does not recognise
 * would always stop it. In a session they are told of it, and may object.
 */
export async function stopResetInSession(
  db: Pick<Prisma.TransactionClient, 'secondStepReset'>,
  signInId: string,
): Promise<void> {
  await stopReset(db, { signInId, removesPasskeys: false }, 'SECOND_STEP');
}

/**
 * Stops the ones open in an account whose person asks to delete it, as they
 * could from the settings. One that removes the passkeys goes on: whoever is
 * in a session would stop it this way.
 */
export async function stopResetsAsLeaving(
  tx: Pick<Prisma.TransactionClient, 'secondStepReset' | 'signIn'>,
  userId: string,
): Promise<void> {
  const signIns = await tx.signIn.findMany({
    where: { userId },
    select: { id: true },
  });
  const signInId = { in: signIns.map(({ id }) => id) };
  await stopReset(tx, { signInId, removesPasskeys: false }, 'SETTINGS');
}

/** What says whether somebody objected to a reset that removes the passkeys. */
export const OBJECTION_SELECT = {
  state: true,
  endedBy: true,
  afterObjection: true,
  startedById: true,
  createdAt: true,
  endedAt: true,
} satisfies Prisma.SecondStepResetSelect;

/**
 * Whether removing the passkeys of a sign-in was objected to and is still not
 * settled, by the last reset that was to remove them: somebody in a session
 * stopped it, not long ago.
 */
export function isObjected(
  last: Pick<
    SecondStepReset,
    'state' | 'endedBy' | 'afterObjection' | 'createdAt' | 'endedAt'
  > | null,
  now: Date,
): boolean {
  if (!last || last.state === 'DONE') return false;
  // From when it was stopped, not from when it was asked for.
  const since = last.endedAt ?? last.createdAt;
  const counts =
    now.getTime() - since.getTime() < SECOND_STEP_RESET_OBJECTION_DAYS * DAY_MS;
  return counts && (last.afterObjection || last.endedBy === 'SETTINGS');
}

/**
 * Refuses while a reset that removes the passkeys of a sign-in is open: until
 * it ends no passkey is added, and no Profile leaves that sign-in. Otherwise
 * whoever its person does not recognise could take the Profiles elsewhere, or
 * be left with a passkey of their own.
 */
export async function assertPasskeysNotInQuestion(
  db: Pick<Prisma.TransactionClient, 'secondStepReset'>,
  signInId: string,
): Promise<void> {
  const open = await db.secondStepReset.count({
    where: { signInId, removesPasskeys: true, ...openResetWhere(new Date()) },
  });
  if (open > 0) throw AppException.Conflict(ErrorCode.PASSKEYS_IN_QUESTION);
}

/**
 * Refuses a passkey as the proof of who somebody is while a reset that removes
 * those of the sign-in is open, or was objected to: there are two sides, and
 * the passkeys are what they disagree on. The password still proves it.
 */
export async function assertPasskeysProve(
  db: Pick<Prisma.TransactionClient, 'secondStepReset'>,
  signInId: string,
): Promise<void> {
  const now = new Date();
  const ofPasskeys = { signInId, removesPasskeys: true };
  const [open, last] = await Promise.all([
    db.secondStepReset.count({
      where: { ...ofPasskeys, ...openResetWhere(now) },
    }),
    db.secondStepReset.findFirst({
      where: ofPasskeys,
      orderBy: { createdAt: 'desc' },
      select: OBJECTION_SELECT,
    }),
  ]);
  if (open > 0 || isObjected(last, now)) {
    throw AppException.Conflict(ErrorCode.PASSKEYS_PROVE_NOTHING);
  }
}

// A Profile that staff paused because somebody else got into it is not
// sanctioned: its person is who this is for.
function isNotSanctioned(profile: SessionProfileCandidate, now: Date): boolean {
  return (
    isProfileUsable(profile, now) ||
    (!profile.isAccountBanned && profile.suspensionCause === 'COMPROMISED')
  );
}

/** What says whether the second step of a sign-in may be taken off. */
export const RESET_SIGN_IN_SELECT = {
  id: true,
  userId: true,
  email: true,
  isTwoFactorEnabled: true,
  passwordResetRequiredAt: true,
  passwordResetByEmailAt: true,
  profiles: { select: SESSION_PROFILE_SELECT },
  user: {
    select: {
      email: true,
      signIns: { select: { email: true } },
      dateOfBirth: true,
      locale: true,
      isActive: true,
      isRootBanned: true,
      deactivatedAt: true,
      deletedAt: true,
      scheduledDeletionAt: true,
    },
  },
} satisfies Prisma.SignInSelect;

export type ResetSignIn = Prisma.SignInGetPayload<{
  select: typeof RESET_SIGN_IN_SELECT;
}>;

/** Why a reset is refused and, when a wait solves it, until when. */
export interface NoReset {
  code: ErrorCode;
  until?: Date;
}

/**
 * Why the password of a sign-in says nothing of who its person is, or null:
 * it has to be reset, or whoever reads its email set it a short time ago.
 */
export function whyNoPassword(
  signIn: Pick<
    ResetSignIn,
    'passwordResetRequiredAt' | 'passwordResetByEmailAt'
  >,
  now: Date,
): NoReset | null {
  if (signIn.passwordResetRequiredAt) {
    return { code: ErrorCode.SECOND_STEP_RESET_PASSWORD_FIRST };
  }
  const { passwordResetByEmailAt } = signIn;
  if (!passwordResetByEmailAt) return null;
  const until = new Date(
    passwordResetByEmailAt.getTime() +
      SECOND_STEP_RESET_AFTER_PASSWORD_DAYS * DAY_MS,
  );
  return until > now
    ? { code: ErrorCode.SECOND_STEP_RESET_PASSWORD_RECENT, until }
    : null;
}

/**
 * Why the second step of a sign-in cannot be taken off for its person, or
 * null. Looked at when it is started, when it is confirmed and when its time
 * comes. An account its own person put aside, or asked to delete and can still
 * come back, comes back when they sign in, so it may: without their second step
 * they could not call it off. With `evenIfOff`, a second step that is off
 * already is no reason either: whoever is in a session can turn it off, and
 * would stop with it one that removes the passkeys.
 */
export async function whyNoReset(
  db: Pick<Prisma.TransactionClient, 'adminIdentity'>,
  signIn: ResetSignIn,
  now: Date,
  { evenIfOff = false }: { evenIfOff?: boolean } = {},
): Promise<NoReset | null> {
  const { user, profiles } = signIn;
  if (!signIn.isTwoFactorEnabled && !evenIfOff) {
    return { code: ErrorCode.SECOND_STEP_RESET_NOT_ON };
  }
  const canComeBack =
    user.scheduledDeletionAt !== null && user.scheduledDeletionAt > now;
  if (
    user.isRootBanned ||
    (!canComeBack &&
      (user.deletedAt ||
        user.scheduledDeletionAt ||
        (!user.isActive && !user.deactivatedAt))) ||
    !profiles.some((profile) => isNotSanctioned(profile, now))
  ) {
    return { code: ErrorCode.SECOND_STEP_RESET_ACCOUNT };
  }
  // The same person, whichever of their emails the staff access is under.
  const emails = [user.email, ...user.signIns.map((of) => of.email)];
  const staff = await db.adminIdentity.count({
    where: {
      status: 'ACTIVE',
      OR: [{ linkedUserId: signIn.userId }, emailIn(emails)],
    },
  });
  if (staff > 0) return { code: ErrorCode.SECOND_STEP_RESET_STAFF };
  return whyNoPassword(signIn, now);
}

/**
 * Holds a sign-in until the transaction ends, before anything of its second
 * step is read or written.
 */
export async function holdSignIn(
  tx: Prisma.TransactionClient,
  signInId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "sign_ins" WHERE id = ${signInId} FOR NO KEY UPDATE`;
}

// The class of the locks of the tries at a date of birth; the second key is
// the hash of the account.
const DATE_TRIES_LOCK = 7_340_014;

/**
 * Holds the tries at the date of birth of an account until the transaction
 * ends: the next one counts what this one wrote. An account has several
 * sign-ins and one count, so holding a sign-in is not enough. Taken before
 * anything else is held.
 */
export async function holdDateTries(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${DATE_TRIES_LOCK}::int4, hashtext(${userId}::text))`;
}

/**
 * Why no other date of birth is compared for an account, or null. The failed
 * ones are counted in the audit log, whoever wrote them, so nothing that
 * forgets (a cache) gives tries back.
 */
export async function whyNoMoreDates(
  tx: Pick<Prisma.TransactionClient, 'adminAuditLog'>,
  userId: string,
  now: Date,
): Promise<NoReset | null> {
  const failed = await tx.adminAuditLog.findMany({
    where: {
      action: 'SECOND_STEP_RESET_CHECK_FAILED',
      targetId: userId,
      createdAt: { gt: new Date(now.getTime() - DATE_TRIES_MS) },
    },
    orderBy: { createdAt: 'desc' },
    take: SECOND_STEP_RESET_DATE_TRIES,
    select: { createdAt: true },
  });
  if (failed.length < SECOND_STEP_RESET_DATE_TRIES) return null;
  // Once the oldest of them is out of the count.
  const until = new Date(
    failed[failed.length - 1].createdAt.getTime() + DATE_TRIES_MS,
  );
  return { code: ErrorCode.SECOND_STEP_RESET_CHECKS_SPENT, until };
}

/**
 * Whether a date of birth is a day (YYYY-MM-DD). It is kept as a moment, and
 * its day is the one of UTC wherever this runs.
 */
export function isDay(dateOfBirth: Date, day: string): boolean {
  return dateOfBirth.toISOString().slice(0, 10) === day;
}
