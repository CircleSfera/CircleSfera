import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SubscriptionStatus } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { ENTITLED_STATUSES } from '../common/constants/plan-features.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { classifyStripeError } from '../stripe/stripe-errors.js';
import {
  StripeRefundsService,
  type SubscriptionPaymentRefund,
} from '../stripe/stripe-refunds.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import { endAtProvider } from './stripe-subscription.js';
import {
  refundRefusedForGood,
  type UnusedPart,
  unusedPartOfInvoice,
} from './unused-part.js';
import { WITHDRAWAL_CLAIM_MS } from './withdrawal-rules.js';

// The key of the refund of an add-on ended in a plan, one for each payment
// refunded: the period that held its end and any renewal charged after it.
function addOnInPlanRefundKey(
  stripeSubscriptionId: string,
  invoiceId: string | null,
): string {
  return `add-on-in-plan-${stripeSubscriptionId}-${invoiceId ?? 'none'}`;
}

// How many times refunding an add-on ended in a plan is tried (the notice,
// then the hourly job) before a refund that keeps failing is left to staff.
const ADD_ON_IN_PLAN_TRIES = 24;

// How many times ending an add-on ended in a plan at the provider fails
// before staff are told, once; counted apart from the refund's tries, so a
// long outage of the provider never spends them. It is tried again every
// hour after that too: until it ends there, the provider may charge it.
const ADD_ON_END_TRIES = 24;

// The Studio's add-on beside a plan that includes it: it ends with the plan, and
// what was left of it is given back.
@Injectable()
export class StudioAddOnService {
  private readonly logger = new Logger(StudioAddOnService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeRefundsService)
    private readonly stripeRefunds: StripeRefundsService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
  ) {}

  // Whether the running plan (not an add-on) of a Profile gives the
  // Studio's Pro features.
  async planIncludesStudioPro(
    profileId: string,
    db: Pick<PrismaService, 'platformSubscription'> = this.prisma,
  ): Promise<boolean> {
    const count = await db.platformSubscription.count({
      where: {
        profileId: profileId || '__no_profile__',
        addOn: false,
        status: { in: [...ENTITLED_STATUSES] },
        plan: { features: { has: 'studio_pro' } },
      },
    });
    return count > 0;
  }

  // A Profile whose plan includes the Studio's Pro features (Creator,
  // Business) holds no add-on beside it: when
  // such a plan runs beside the add-on (bought while holding it, or two
  // checkouts at once), the add-on ends at once and the unused part of the
  // period paid for it is refunded to the card, monthly or yearly alike. An
  // add-on cancelled at the end of its period, still in force, ends the same
  // way; one withdrawn from was already settled.
  //
  // Three steps, each safe to repeat:
  // 1. Ended here, with the plan's own row, in the plan's checkout notice
  //    (endAddOnsInPlan): the row CANCELLED and the moment it ended kept, in
  //    one conditional write, so no withdrawal can start on it any more and
  //    a notice read before the provider ends it never sets it running
  //    again. Nothing here can fail at the provider, so the plan's notice
  //    (benefits, receipt) never waits on the add-on.
  // 2. Settled at the provider after the plan's notice, and every hour until
  //    done (settleAddOnsEndedInPlan): ended there first, with no proration,
  //    and its open invoices voided, whatever the refund does next, so it is
  //    never charged again beside the plan (an end that keeps failing is
  //    tried every hour, and told to staff once after ADD_ON_END_TRIES).
  //    Then the unused part from the moment it ended refunded to the card
  //    (unusedPartOfInvoice, the share a withdrawal uses), never twice: a
  //    refund already made for the add-on, for this reason or a withdrawal,
  //    counts. A renewal the provider charged after it ended (its end there
  //    kept failing past the renewal date) is refunded in full beside it.
  //    A withdrawal that claimed the row before it ended here refunds it
  //    instead: while its claim holds nothing is done, and once it has
  //    marked the row withdrawn the add-on is settled with nothing more.
  // 3. Marked settled once, conditionally: what was refunded, and what the
  //    card could not take (paid from the balance or a credit, or a refund
  //    the card or its bank refuses for good, or that keeps failing for
  //    ADD_ON_IN_PLAN_TRIES tries), which staff pay back, told to them once.
  async endAddOnsInPlan(
    tx: Pick<PrismaService, 'platformSubscription'>,
    profileId: string,
  ): Promise<number> {
    if (!(await this.planIncludesStudioPro(profileId, tx))) return 0;
    const { count } = await tx.platformSubscription.updateMany({
      where: {
        profileId,
        addOn: true,
        withdrawnAt: null,
        endedInPlanAt: null,
        // An add-on still charged or still being tried again ends too, and
        // one cancelled at the end of its period, still in force.
        status: { in: [...ENTITLED_STATUSES] },
      },
      data: {
        status: SubscriptionStatus.CANCELLED,
        cancelAtPeriodEnd: false,
        endedInPlanAt: new Date(),
      },
    });
    return count;
  }

  // Settles the add-ons ended in a plan and not settled yet (of one Profile,
  // or any), the ones looked at longest ago first, so one that keeps failing
  // never holds up the others. How many were settled. Never throws.
  async settleAddOnsEndedInPlanOf(
    profileId: string | null,
    limit = 25,
  ): Promise<number> {
    let settled = 0;
    try {
      const addOns = await this.prisma.platformSubscription.findMany({
        where: {
          ...(profileId && { profileId }),
          addOn: true,
          endedInPlanAt: { not: null },
          endedInPlanSettledAt: null,
        },
        select: {
          id: true,
          profileId: true,
          stripeSubscriptionId: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          endedInPlanAt: true,
          endedInPlanAttempts: true,
          endedInPlanEndAttempts: true,
          withdrawnAt: true,
          withdrawalClaimedAt: true,
        },
        orderBy: { updatedAt: 'asc' },
        take: limit,
      });
      for (const addOn of addOns) {
        if (await this.settleAddOnEndedInPlan(addOn)) settled++;
      }
    } catch (err) {
      this.logger.error(
        `Add-ons ended in a plan could not be looked for (${classifyStripeError(err)})`,
      );
    }
    return settled;
  }

  // The add-ons ended in a plan whose settling at the provider failed (or
  // never ran) are tried again every hour.
  @Cron(CronExpression.EVERY_HOUR)
  async settleAddOnsEndedInPlan(limit = 25): Promise<number> {
    return this.settleAddOnsEndedInPlanOf(null, limit);
  }

  // Whether it was settled now. A failure is reported and counted, never
  // thrown: the next try (the hourly job) goes on from there.
  private async settleAddOnEndedInPlan(addOn: {
    id: string;
    profileId: string | null;
    stripeSubscriptionId: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    endedInPlanAt: Date | null;
    endedInPlanAttempts: number | null;
    endedInPlanEndAttempts?: number | null;
    withdrawnAt?: Date | null;
    withdrawalClaimedAt?: Date | null;
  }): Promise<boolean> {
    const stripeSubscriptionId = addOn.stripeSubscriptionId;
    const endedAt = addOn.endedInPlanAt ?? new Date();

    // A withdrawal claimed it before it ended here (a claim can be taken
    // only before): that withdrawal ends it at the provider, refunds it,
    // records the refund and tells staff what they owe. Once it has marked
    // the row withdrawn, the add-on is settled with nothing more; while its
    // claim holds, it is left to it. A claim left by a request that stopped
    // half-way holds no longer, and the refund below counts any refund it
    // made.
    if (addOn.withdrawnAt) {
      const { count } = await this.prisma.platformSubscription.updateMany({
        where: { id: addOn.id, endedInPlanSettledAt: null },
        data: {
          endedInPlanSettledAt: new Date(),
          endedInPlanRefundCents: 0,
          endedInPlanRefundId: null,
          endedInPlanStaffOwesCents: 0,
        },
      });
      return count > 0;
    }
    if (
      addOn.withdrawalClaimedAt &&
      Date.now() - addOn.withdrawalClaimedAt.getTime() < WITHDRAWAL_CLAIM_MS
    ) {
      return false;
    }

    const failed = async (
      err: unknown,
      step: string,
      tries:
        | { endedInPlanAttempts: number }
        | { endedInPlanEndAttempts: number },
    ) => {
      this.logger.error(
        `The add-on ${stripeSubscriptionId} ended in a plan could not be ${step} (${classifyStripeError(err)}); it is tried again`,
      );
      Sentry.captureException(err, {
        tags: { area: 'add-on-in-plan' },
        fingerprint: ['add-on-in-plan-unsettled', addOn.id],
        extra: {
          platformSubscriptionId: addOn.id,
          stripeSubscriptionId,
          profileId: addOn.profileId,
          step,
          ...tries,
        },
      });
      await this.prisma.platformSubscription
        .updateMany({
          where: { id: addOn.id, endedInPlanSettledAt: null },
          data: tries,
        })
        .catch(() => undefined);
      return false;
    };

    // 1. Never charged again, whatever the refund does. Its tries are
    // counted apart: an outage of the provider never spends the refund's.
    const endAttempt = (addOn.endedInPlanEndAttempts ?? 0) + 1;
    try {
      await endAtProvider(this.stripeSubscriptions, stripeSubscriptionId);
      await this.stripeSubscriptions.voidOpenInvoices(stripeSubscriptionId);
    } catch (err) {
      if (endAttempt === ADD_ON_END_TRIES) {
        const message = `Add-on ${stripeSubscriptionId} of profile ${addOn.profileId} ended beside a plan that includes it could not be ended at the provider after ${endAttempt} tries; staff must end it there (it is still tried every hour)`;
        this.logger.error(message);
        Sentry.captureMessage(message, {
          level: 'warning',
          tags: { area: 'add-on-in-plan' },
          fingerprint: ['add-on-in-plan-not-ended', addOn.id],
          extra: {
            platformSubscriptionId: addOn.id,
            stripeSubscriptionId,
            profileId: addOn.profileId,
          },
        });
      }
      return failed(err, 'ended at the provider', {
        endedInPlanEndAttempts: endAttempt,
      });
    }

    // 2. The unused part from the moment it ended, and any renewal charged
    // after it, refunded once, each from its own payment.
    const attempt = (addOn.endedInPlanAttempts ?? 0) + 1;
    let parts: UnusedPart[] | null = null;
    let refusal: unknown = null;
    try {
      parts = await this.addOnOwedSince(addOn, endedAt.getTime());
    } catch (err) {
      if (attempt < ADD_ON_IN_PLAN_TRIES) {
        return failed(err, 'refunded', { endedInPlanAttempts: attempt });
      }
      refusal = err;
    }
    let refundedCents = 0;
    const refundIds: string[] = [];
    // What the card could not take is the team's to pay back, as for a
    // withdrawal; null when what is owed could not be worked out.
    let owedByStaffCents: number | null = null;
    if (parts) {
      owedByStaffCents = 0;
      for (const part of parts) {
        let partRefunded: SubscriptionPaymentRefund = {
          refund: null,
          refundedCents: 0,
        };
        if (part.refundCents > 0 && part.paymentIntentId) {
          try {
            partRefunded = await this.stripeRefunds.refundSubscriptionPayment({
              paymentIntentId: part.paymentIntentId,
              amountInCents: part.refundCents,
              idempotencyKey: addOnInPlanRefundKey(
                stripeSubscriptionId,
                part.invoiceId,
              ),
              metadata: {
                reason: 'add_on_in_plan',
                platformSubscriptionId: addOn.id,
              },
            });
          } catch (err) {
            if (!refundRefusedForGood(err) && attempt < ADD_ON_IN_PLAN_TRIES) {
              return failed(err, 'refunded', { endedInPlanAttempts: attempt });
            }
            refusal = err;
          }
        }
        refundedCents += partRefunded.refundedCents;
        if (partRefunded.refund) refundIds.push(partRefunded.refund.id);
        owedByStaffCents +=
          part.owedByStaffCents +
          Math.max(0, part.refundCents - partRefunded.refundedCents);
      }
    }

    // 3. Settled once, and never on a row a withdrawal has marked (one that
    // outlived its claim): each refund is recorded once.
    const { count } = await this.prisma.platformSubscription.updateMany({
      where: { id: addOn.id, endedInPlanSettledAt: null, withdrawnAt: null },
      data: {
        endedInPlanSettledAt: new Date(),
        endedInPlanRefundCents: refundedCents,
        endedInPlanRefundId: refundIds.length ? refundIds.join(',') : null,
        endedInPlanStaffOwesCents: owedByStaffCents,
        ...(refusal !== null && { endedInPlanAttempts: attempt }),
      },
    });
    // Settled by another try at the same time: that one tells the team.
    if (count === 0) return false;

    const message =
      owedByStaffCents === null
        ? `Add-on ${stripeSubscriptionId} of profile ${addOn.profileId} ended beside a plan that includes it; the unused part could not be worked out and staff must refund it`
        : `Add-on ${stripeSubscriptionId} of profile ${addOn.profileId} ended beside a plan that includes it: ${refundedCents} cents refunded${
            owedByStaffCents > 0
              ? `; ${owedByStaffCents} cents are owed by staff`
              : ''
          }`;
    this.logger.log(message);
    if (owedByStaffCents === null || owedByStaffCents > 0) {
      Sentry.captureMessage(message, {
        level: 'warning',
        tags: { area: 'add-on-in-plan' },
        fingerprint: ['add-on-in-plan-owed', addOn.id],
        extra: {
          platformSubscriptionId: addOn.id,
          stripeSubscriptionId,
          paymentIntentIds: (parts ?? [])
            .map((part) => part.paymentIntentId)
            .filter(Boolean),
          refundIds,
          owedByStaffCents,
          // Why the refund was left to staff: the provider's error, never its
          // message.
          refusal:
            refusal === null
              ? null
              : [
                  (refusal as { type?: string })?.type ?? 'unknown',
                  (refusal as { code?: string })?.code,
                ]
                  .filter(Boolean)
                  .join(': '),
        },
      });
    }
    return true;
  }

  // What an add-on ended in a plan at `endedAt` owes back, one part for
  // each payment it is refunded from: the unused part of the period that
  // held its end, and in full each renewal the provider charged after it
  // (its end there kept failing past its renewal date, while the row was
  // already CANCELLED). Nothing is changed here.
  private async addOnOwedSince(
    addOn: {
      stripeSubscriptionId: string;
      currentPeriodStart: Date;
      currentPeriodEnd: Date;
    },
    endedAt: number,
  ): Promise<UnusedPart[]> {
    const latest = await this.stripeSubscriptions.latestPaidInvoice(
      addOn.stripeSubscriptionId,
    );
    // Not charged since it ended: the period last paid held its end.
    if (!latest || latest.periodStart.getTime() < endedAt) {
      return [unusedPartOfInvoice(latest, addOn, endedAt)];
    }
    const parts: UnusedPart[] = [];
    for (const invoice of await this.stripeSubscriptions.paidInvoices(
      addOn.stripeSubscriptionId,
    )) {
      const start = invoice.periodStart.getTime();
      if (start >= endedAt) {
        // A period wholly after its end: unused from its first moment.
        parts.push(unusedPartOfInvoice(invoice, addOn, start));
        continue;
      }
      parts.push(unusedPartOfInvoice(invoice, addOn, endedAt));
      break;
    }
    return parts;
  }
}
