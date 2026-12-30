import { ageOn, ErrorCode, PAYER_MIN_AGE } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { AppException } from '../errors/app.exception.js';

/**
 * Only someone 18 or older pays on CircleSfera: a person PAYER_MIN_AGE or
 * older by the date of birth on their account. That is the
 * date given at sign-up, or the one read from an identity document, which
 * replaces it once read. Asked before any checkout opens: plans, the add-on
 * and promotions. The app itself is open from a younger age. Whether the
 * identity must also be verified is decided by what is bought: a plan with
 * the verified badge (assertIdentityForBadge).
 *
 * Once staff rejected a promotion of theirs because whoever paid was under
 * 18, the date given at sign-up is not enough: nothing is paid for until the
 * date comes from a document, or the rejection is overturned on appeal.
 */
export async function assertPayerOfAge(
  db: Pick<Prisma.TransactionClient, 'user' | 'promotion' | 'appeal'>,
  userId: string,
): Promise<void> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { dateOfBirth: true, dateOfBirthVerified: true },
  });
  const ofAge = !!user?.dateOfBirth && ageOn(user.dateOfBirth) >= PAYER_MIN_AGE;
  if (!ofAge) {
    throw AppException.Forbidden(
      ErrorCode.PAYER_UNDER_AGE,
      `Only people ${PAYER_MIN_AGE} or older can pay.`,
      { minAge: PAYER_MIN_AGE },
    );
  }
  if (!user.dateOfBirthVerified && (await foundUnderAge(db, userId))) {
    throw AppException.Forbidden(
      ErrorCode.PAYER_AGE_PROOF_REQUIRED,
      'Your identity is verified before you pay again.',
      { minAge: PAYER_MIN_AGE },
    );
  }
}

// Whether a promotion of theirs stands rejected because whoever paid was
// under 18. One overturned on appeal keeps its rule, so the appeal is read.
async function foundUnderAge(
  db: Pick<Prisma.TransactionClient, 'promotion' | 'appeal'>,
  userId: string,
): Promise<boolean> {
  const rejected = await db.promotion.findMany({
    where: { userId, rejectionRule: 'BUYER_UNDER_18' },
    select: { id: true },
  });
  if (rejected.length === 0) return false;
  const ids = rejected.map(({ id }) => id);
  const overturned = await db.appeal.findMany({
    where: {
      userId,
      targetType: 'PROMOTION_REJECTION',
      targetId: { in: ids },
      status: 'APPROVED',
    },
    select: { targetId: true },
  });
  const won = new Set(overturned.map(({ targetId }) => targetId));
  return ids.some((id) => !won.has(id));
}

/**
 * A plan with the verified badge is bought only with a verified identity:
 * the badge says the person is who they say they are. What carries no badge (the add-on, promotions) needs none.
 */
export async function assertIdentityForBadge(
  db: Pick<Prisma.TransactionClient, 'user'>,
  userId: string,
  features: readonly string[],
): Promise<void> {
  if (!features.includes('verified_badge')) return;
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { identityVerifiedAt: true },
  });
  if (!user?.identityVerifiedAt) {
    // The code lets the app offer the verification.
    throw AppException.Forbidden(
      ErrorCode.IDENTITY_VERIFICATION_REQUIRED,
      'A plan with the verified badge needs your identity verified first.',
    );
  }
}
