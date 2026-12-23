import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { followHandRefund } from '../common/payments/hand-refunds.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeService } from '../stripe/stripe.service.js';
import { PaymentEventsService } from './payment-events.service.js';
import { PaymentsService } from './payments.service.js';

// How far back the failed refunds are read: less than the time the notices
// already processed are kept for, so none is processed twice.
const LOOK_BACK_MS = 25 * 24 * 60 * 60 * 1000;

// How many refunds one run asks the provider about.
const BATCH = 50;

/**
 * Finds the refunds that gave no money back though they were asked for: the
 * bank can refuse one days after taking it. The provider is asked, so it does
 * not depend on which notices it sends to the server.
 */
@Injectable()
export class RefundWatchService {
  private readonly logger = new Logger(RefundWatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly payments: PaymentsService,
    private readonly paymentEvents: PaymentEventsService,
  ) {}

  // Each is processed as its notice would be: once, whoever comes first.
  @Cron(CronExpression.EVERY_HOUR)
  async applyFailedRefunds(now = new Date()): Promise<void> {
    try {
      const events = await this.stripe.listFailedRefundEvents(
        new Date(now.getTime() - LOOK_BACK_MS),
      );
      for (const event of events) {
        // One that fails is logged there and tried again on the next run.
        await this.payments.processWebhookEvent(event).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn('Could not read the refunds that failed', error);
    }
  }

  // What was left to staff and given back whole before anybody left it to them:
  // no notice comes after that to settle it.
  @Cron(CronExpression.EVERY_HOUR)
  async settleGivenBack(): Promise<void> {
    const waiting = {
      select: { id: true },
      where: { refundSkippedAt: { not: null } },
    };
    const [promotions, adPayments] = await Promise.all([
      this.prisma.promotion.findMany({
        ...waiting,
        where: { ...waiting.where, refundedAt: null },
      }),
      this.prisma.adCampaignPayment.findMany({
        ...waiting,
        where: { ...waiting.where, closedAt: null },
      }),
    ]);
    const payments = await this.prisma.transaction.findMany({
      where: {
        amount: { gt: 0 },
        refundedCents: { gt: 0 },
        OR: [
          { promotionId: { in: promotions.map(({ id }) => id) } },
          { adPaymentId: { in: adPayments.map(({ id }) => id) } },
        ],
      },
      select: { id: true },
    });
    for (const { id } of payments) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "transactions" WHERE id = ${id} FOR NO KEY UPDATE`;
          await followHandRefund(tx, id);
        });
      } catch (error) {
        this.logger.warn(`Payment ${id} could not be looked at`, error);
      }
    }
  }

  // The refunds of promotions written down before the bank had given them
  // back: each is asked about until it ends.
  @Cron(CronExpression.EVERY_HOUR)
  async confirmRefunds(): Promise<void> {
    const waiting = { refundedAt: { not: null }, refundConfirmedAt: null };
    const promotions = await this.prisma.promotion.findMany({
      where: waiting,
      // The ones asked about longest ago first.
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    for (const { id } of promotions) {
      try {
        const row = await this.prisma.transaction.findFirst({
          where: { promotionId: id, amount: { lt: 0 } },
          orderBy: { createdAt: 'desc' },
          select: { stripePaymentIntentId: true },
        });
        // One without a line of its own was given back by hand.
        const refund = row?.stripePaymentIntentId
          ? await this.stripe.getRefund(row.stripePaymentIntentId)
          : null;
        if (refund?.status === 'failed' || refund?.status === 'canceled') {
          await this.paymentEvents.handleRefundFailed(refund, (paid) =>
            this.stripe.getRefundsOf(paid),
          );
        }
        const isWaiting =
          refund?.status === 'pending' || refund?.status === 'requires_action';
        await this.prisma.promotion.updateMany({
          where: { id, ...waiting },
          // One still pending only moves behind the others. One that failed is
          // owed again and no longer here, or nothing of it is owed.
          data: isWaiting
            ? { updatedAt: new Date() }
            : { refundConfirmedAt: new Date() },
        });
      } catch (error) {
        this.logger.warn(
          `The refund of promotion ${id} could not be checked`,
          error,
        );
      }
    }
  }
}
