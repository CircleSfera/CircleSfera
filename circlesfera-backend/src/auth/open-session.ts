import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';

/** Who asks: the account, the sign-in and the session of a request. */
export interface SignInSession {
  userId: string;
  signInId?: string;
  sessionId?: string;
}

/**
 * Refuses a session that was closed. Its access token outlives it for a few
 * minutes, and must not be enough to change how the account is entered.
 */
export async function assertSessionOpen(
  db: Pick<Prisma.TransactionClient, 'refreshToken'>,
  { userId, sessionId }: SignInSession,
): Promise<void> {
  const live = sessionId
    ? await db.refreshToken.count({
        where: {
          userId,
          familyId: sessionId,
          isRevoked: false,
          expiresAt: { gt: new Date() },
        },
      })
    : 0;
  if (live === 0) throw sessionNotKnown();
}

/**
 * The same check, inside the transaction that adds or moves a way to sign in.
 * The sign-in is locked first: a new password writes it and closes the
 * sessions together, so it comes either before, and this finds the session
 * closed, or after what is being written.
 */
export async function lockOpenSession(
  tx: Prisma.TransactionClient,
  session: SignInSession,
  signInId = session.signInId ?? '',
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM sign_ins WHERE id = ${signInId} FOR UPDATE`;
  await assertSessionOpen(tx, session);
}

export function sessionNotKnown(): AppException {
  return AppException.Conflict(
    ErrorCode.SESSION_NOT_KNOWN,
    'The current session is not known',
  );
}
