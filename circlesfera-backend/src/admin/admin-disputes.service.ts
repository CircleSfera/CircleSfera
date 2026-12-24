import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction, type Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';

// A lost dispute of an advertising payment, which stops the person from
// buying more until staff settle it with them.
const STOPS_BUYING = {
  status: 'lost',
  settledAt: null,
  transaction: { type: 'AD_CAMPAIGN_PAYMENT', senderId: { not: null } },
} satisfies Prisma.PaymentDisputeWhereInput;

// Disputes mirrored from the payment provider, for staff. A dispute is
// answered in the provider; only what comes after losing one is settled here.
@Injectable()
export class AdminDisputesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getDisputes(page = 1, limit = 20, state?: 'open' | 'closed') {
    const open: Prisma.PaymentDisputeWhereInput = { closedAt: null };
    const where: Prisma.PaymentDisputeWhereInput =
      state === 'open'
        ? open
        : state === 'closed'
          ? { closedAt: { not: null } }
          : {};

    const [disputes, total, openCount] = await Promise.all([
      this.prisma.paymentDispute.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        // Open ones first, the one due soonest on top; then the newest.
        orderBy: [
          { closedAt: { sort: 'desc', nulls: 'first' } },
          { evidenceDueBy: { sort: 'asc', nulls: 'last' } },
          { openedAt: 'desc' },
        ],
        select: {
          id: true,
          stripeDisputeId: true,
          amountCents: true,
          currency: true,
          reason: true,
          status: true,
          evidenceDueBy: true,
          openedAt: true,
          closedAt: true,
          settledAt: true,
          // Who paid, also for a plan invoice, which has no transaction.
          user: { select: { id: true, email: true } },
          transaction: {
            select: {
              id: true,
              type: true,
              sender: { select: { id: true, email: true } },
            },
          },
        },
      }),
      this.prisma.paymentDispute.count({ where }),
      this.prisma.paymentDispute.count({ where: open }),
    ]);

    return {
      data: disputes.map(({ settledAt, ...dispute }) => ({
        ...dispute,
        // Whether what the person may buy is limited because of it.
        stopsBuying:
          dispute.status === STOPS_BUYING.status &&
          settledAt === null &&
          dispute.transaction?.type === STOPS_BUYING.transaction.type &&
          !!dispute.transaction.sender,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        openCount,
      },
    };
  }

  // The person paid what the bank took back, or CircleSfera lets it go: they
  // may buy again. Written once, with who settled it and how.
  async settleDispute(
    adminId: string,
    id: string,
    note: string,
  ): Promise<{ settled: true }> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.paymentDispute.updateMany({
        where: { id, ...STOPS_BUYING },
        data: { settledAt: new Date() },
      });
      if (count === 0) {
        throw AppException.Conflict(
          ErrorCode.DISPUTE_NOT_TO_SETTLE,
          'This dispute has nothing left to settle',
        );
      }
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.DISPUTE_SETTLED,
          targetType: 'DISPUTE',
          targetId: id,
          details: JSON.stringify({ note }),
        },
      });
    });
    return { settled: true };
  }
}
