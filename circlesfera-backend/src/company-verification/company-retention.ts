import { CompanyVerificationStatus, type Prisma } from '@prisma/client';

const { APPROVED, REPLACED } = CompanyVerificationStatus;

// The proof that a company was verified: kept with its documents while the
// verification stands and for a time after it ends, also once its Profile and
// account are gone. Any other application goes with its Profile.
const PROOF: CompanyVerificationStatus[] = [APPROVED, REPLACED];

type Applications = Pick<Prisma.TransactionClient, 'companyVerification'>;

// The documents of an approved application are kept when they were uploaded
// from this moment on. The form told those who uploaded one before it that it
// would be deleted when staff decided, and so it is.
export const COMPANY_DOCUMENTS_KEPT_FROM = new Date('2026-12-30T00:00:00.000Z');

// A verification stands only on a Business Profile: not once its Profile is
// gone or is of another kind.
const NOT_ON_A_BUSINESS_PROFILE = [
  { profileId: null },
  { profile: { is: { accountType: { not: 'BUSINESS' } } } },
] satisfies Prisma.CompanyVerificationWhereInput[];

// Writes down which approved verifications have ended: those no longer on a
// Business Profile. One whose Profile is a Business Profile again stands
// again. The plan ending does not end it: the mark is hidden, and shows when
// the plan returns.
export async function markEndedVerifications(
  prisma: Applications,
  now: Date,
): Promise<void> {
  await prisma.companyVerification.updateMany({
    where: { status: APPROVED, endedAt: null, OR: NOT_ON_A_BUSINESS_PROFILE },
    data: { endedAt: now },
  });
  await prisma.companyVerification.updateMany({
    where: {
      status: APPROVED,
      endedAt: { not: null },
      profile: { is: { accountType: 'BUSINESS' } },
    },
    data: { endedAt: null },
  });
}

// The verifications that ended before a moment, to delete with their
// documents. One approved is among them only while it is still ended. One
// replaced with no date (written by code older than the column) goes by when
// it last changed, which is never earlier than its end.
export const endedVerificationsBefore = (cutoff: Date) =>
  ({
    OR: [
      {
        status: APPROVED,
        endedAt: { lt: cutoff },
        OR: NOT_ON_A_BUSINESS_PROFILE,
      },
      {
        status: REPLACED,
        OR: [
          { endedAt: { lt: cutoff } },
          { endedAt: null, updatedAt: { lt: cutoff } },
        ],
      },
    ],
  }) satisfies Prisma.CompanyVerificationWhereInput;

// Applications that were not approved and whose Profile is gone. The erasure
// of an account leaves none; this finds one started, or left by older code,
// while it ran.
export const strayApplications = {
  profileId: null,
  status: { notIn: PROOF },
} satisfies Prisma.CompanyVerificationWhereInput;

// In the transaction that erases an account, before its Profiles go: what was
// not approved goes now, and what was approved ended when the person deleted
// the account, unless it had ended before.
export async function endCompanyVerificationsOf(
  tx: Applications & Pick<Prisma.TransactionClient, 'user'>,
  userId: string,
): Promise<void> {
  await tx.companyVerification.deleteMany({
    where: { profile: { is: { userId } }, status: { notIn: PROOF } },
  });
  const account = await tx.user.findUnique({
    where: { id: userId },
    select: { deletedAt: true },
  });
  await tx.companyVerification.updateMany({
    where: {
      profile: { is: { userId } },
      status: { in: PROOF },
      endedAt: null,
    },
    data: { endedAt: account?.deletedAt ?? new Date() },
  });
}
