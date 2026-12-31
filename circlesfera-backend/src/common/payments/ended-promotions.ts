import type { Prisma } from '@prisma/client';

// Ends the promotions of a person who is being erased. One that was paid and
// has budget left stays, without its owner nor why staff rejected it: the job
// that refunds what a promotion did not spend gives it back, or leaves it to
// staff. The others go, as nothing of them can be owed. The caller holds the
// payments of the person first, in the order the payment notices do.
export async function endPromotionsOf(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  // Held first: no view is charged from here on, what is left is final, and
  // one paid at this very moment is read as paid.
  await tx.$queryRaw`SELECT id FROM "promotions" WHERE "userId" = ${userId} ORDER BY id FOR UPDATE`;
  await tx.promotion.deleteMany({
    where: {
      userId,
      OR: [{ chargedAt: null }, { budgetCents: { lte: 0 } }],
    },
  });
  await tx.promotion.updateMany({
    where: { userId, status: { in: ['ACTIVE', 'PAUSED'] } },
    data: { status: 'CANCELLED' },
  });
  await tx.promotion.updateMany({
    where: { userId },
    data: {
      rejectionRule: null,
      rejectionReason: null,
      rejectionOverturnedAt: null,
    },
  });
}
