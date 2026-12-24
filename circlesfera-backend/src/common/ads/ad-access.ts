import type { Prisma } from '@prisma/client';

// The withdrawal in force of a person's access to advertising, or null. It is
// of the person: every Profile of theirs is without it.
export function adAccessWithdrawalOf(
  db: Pick<Prisma.TransactionClient, 'adAccessWithdrawal'>,
  userId: string,
) {
  return db.adAccessWithdrawal.findFirst({
    where: { userId, restoredAt: null },
    select: { id: true, reason: true, explanation: true, createdAt: true },
  });
}
