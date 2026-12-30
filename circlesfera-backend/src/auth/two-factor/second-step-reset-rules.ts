import { createHash } from 'node:crypto';
import { ErrorCode } from '@circlesfera/shared';
import type {
  Prisma,
  SecondStepResetEnd,
  SecondStepResetState,
} from '@prisma/client';
import { emailEquals } from '../../common/utils/like-filter.util.js';
import {
  isProfileUsable,
  SESSION_PROFILE_SELECT,
} from '../services/session-profile.util.js';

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
  of: { id: string } | { signInId: string } | { tokenHash: string },
  endedBy: SecondStepResetEnd,
): Promise<boolean> {
  const now = new Date();
  const { count } = await db.secondStepReset.updateMany({
    where: { ...of, ...openResetWhere(now) },
    data: endedReset('STOPPED', now, endedBy),
  });
  return count > 0;
}

/** What says whether the second step of a sign-in may be taken off. */
export const RESET_SIGN_IN_SELECT = {
  id: true,
  userId: true,
  email: true,
  isTwoFactorEnabled: true,
  passwordResetRequiredAt: true,
  profiles: { select: SESSION_PROFILE_SELECT },
  user: {
    select: {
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

/**
 * Why the second step of a sign-in cannot be taken off for its person, or
 * null. Looked at when it is started and again when its time comes. An
 * account its own person put aside comes back when they sign in, so it may.
 */
export async function whyNoReset(
  db: Pick<Prisma.TransactionClient, 'adminIdentity'>,
  signIn: ResetSignIn,
  now: Date,
): Promise<ErrorCode | null> {
  const { user, profiles } = signIn;
  if (!signIn.isTwoFactorEnabled) return ErrorCode.SECOND_STEP_RESET_NOT_ON;
  if (
    user.isRootBanned ||
    user.deletedAt ||
    user.scheduledDeletionAt ||
    (!user.isActive && !user.deactivatedAt) ||
    !profiles.some((profile) => isProfileUsable(profile, now))
  ) {
    return ErrorCode.SECOND_STEP_RESET_ACCOUNT;
  }
  const staff = await db.adminIdentity.count({
    where: {
      status: 'ACTIVE',
      OR: [{ linkedUserId: signIn.userId }, emailEquals(signIn.email)],
    },
  });
  return staff > 0 ? ErrorCode.SECOND_STEP_RESET_STAFF : null;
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
