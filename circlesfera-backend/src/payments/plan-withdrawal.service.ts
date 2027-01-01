import { ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { type PlatformSubscription, SubscriptionStatus } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { withdrawalDeadline } from '../common/consumer/withdrawal-consent.js';
import { AppException } from '../common/errors/app.exception.js';
import { PlanEmailsService } from '../email/plan-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { classifyStripeError } from '../stripe/stripe-errors.js';
import {
  StripeRefundsService,
  type SubscriptionPaymentRefund,
} from '../stripe/stripe-refunds.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import { subscriptionInterval } from '../stripe/subscription-period.js';
import { UsersService } from '../users/users.service.js';
import { MOVED_TO_PLAN_KEY } from './plan-change.js';
import { noMoveHolds, refuseChangeInProgress } from './plan-change-rules.js';
import { PlanStatusService } from './plan-status.service.js';
import {
  ENDED_AT_PROVIDER,
  endAtProvider,
  type StripeSubscriptionState,
} from './stripe-subscription.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';
import { refundRefusedForGood, unusedPartOfInvoice } from './unused-part.js';
import { WITHDRAWAL_CLAIM_MS, withdrawalOpen } from './withdrawal-rules.js';

// The key of the refund of a withdrawal. A withdrawal and the end of an
// add-on in a plan never share a key: asked with another amount under the
// same key, the provider refuses the second for a day. They never refund at
// once either (the withdrawal's claim, withdrawalClaimedAt), and each counts
// what the other refunded on the payment (refundSubscriptionPayment).
function withdrawalRefundKey(stripeSubscriptionId: string): string {
  return `plan-withdrawal-${stripeSubscriptionId}`;
}

// How many times finishing a withdrawal that stopped half-way is tried, once
// an hour, before what is left is the team's to pay back. Three days: longer
// than the provider keeps the answer of a key, so a stored failure is asked
// again.
const WITHDRAWAL_TRIES = 72;

// One that started longer ago than this is not refunded on its own: the team
// may have paid it back in a way the provider does not know of.
const WITHDRAWAL_TOO_OLD_MS = 7 * 24 * 60 * 60 * 1000;

// A withdrawal that started settling at the provider and was never marked, nor
// left to the team (finished with no withdrawal written down).
const UNFINISHED_WITHDRAWAL = {
  withdrawnAt: null,
  withdrawalFinishedAt: null,
  endedInPlanAt: null,
  withdrawalClaimedAt: { not: null },
};

// What a withdrawal settled at the provider gave back: the refunds, what they
// come to, and the payments that could not be refunded.
type SettledWithdrawal = {
  refunds: string[];
  refundedCents: number;
  currency: string | null;
  refused: string[];
};

// The payer withdraws from a plan within its 14 days: it ends now and the unused
// part is refunded.
@Injectable()
export class PlanWithdrawalService {
  private readonly logger = new Logger(PlanWithdrawalService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeRefundsService)
    private readonly stripeRefunds: StripeRefundsService,
    @Inject(StripeSubscriptionsService)
    private readonly stripeSubscriptions: StripeSubscriptionsService,
    @Inject(PlanEmailsService) private readonly emailService: PlanEmailsService,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(SubscriptionSyncService)
    private readonly sync: SubscriptionSyncService,
    @Inject(PlanStatusService) private readonly planStatus: PlanStatusService,
  ) {}

  // Withdraws from the contract of the plan of the Profile in use (or its
  // add-on) within 14 days of buying it (TRLGDCU Art. 108): the
  // plan ends now, its benefits stop now, and the part of what was paid for
  // the period not used is refunded to the card. Only the person who pays
  // it can. After the 14 days it is refused; cancelling at the end of the
  // period still works.
  //
  // Public contract: the endpoints POST plan/withdraw and plan/studio-pro/withdraw, the
  // `withdrawableUntil` field of the billing status and the error code
  // WITHDRAWAL_PERIOD_ENDED.
  //
  // Steps, all in the one request that asks for it:
  // 1. Checked, with nothing changed: the 14 days, counted from the purchase
  //    at the provider, and the refund owed for the unused part, worked out
  //    once from the paid invoice.
  // 2. Settled at the provider first (settleWithdrawal): the plan ended, its
  //    open invoices voided, the unused part refunded to the card. Each step
  //    can be repeated (an ended plan counts as ended, and the refund is
  //    looked for by its metadata before one is made), so when one fails
  //    nothing is marked here, the person is told to try again, and trying
  //    again finishes it without refunding twice. One the provider has ended
  //    is also finished by the hourly job (finishWithdrawals).
  // 3. Marked, in one conditional write: withdrawn, CANCELLED, what was
  //    refunded and what the team owes, so the benefits stop. A second
  //    request at the same time finds the row marked and tells no one.
  // 4. The team told what it owes; the payer emailed.
  // The request acts on the running plan; with none running, on a withdrawal
  // of it that stopped half-way.
  async withdrawPlan(userId: string, profileId: string, addOn = false) {
    const subscription = await this.prisma.platformSubscription.findFirst({
      where: {
        userId,
        profileId: profileId || '__no_profile__',
        addOn,
        withdrawnAt: null,
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.PAST_DUE,
          ],
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!subscription) {
      const unfinished = await this.prisma.platformSubscription.findFirst({
        where: {
          userId,
          profileId: profileId || '__no_profile__',
          addOn,
          ...UNFINISHED_WITHDRAWAL,
        },
        orderBy: { withdrawalClaimedAt: 'desc' },
      });
      const outcome = unfinished && (await this.finishWithdrawal(unfinished));
      if (!outcome || outcome === 'let go') {
        throw AppException.NotFound(
          ErrorCode.SUBSCRIPTION_NOT_FOUND,
          'This profile has no plan to withdraw from',
        );
      }
      if (outcome === 'failed') this.withdrawalNotCompleted();
      return this.planStatus.getBillingStatus(userId, profileId);
    }

    // An earlier request may have ended it at the provider, with its notice
    // still to come: what it left is finished as it stood then, not as now.
    if (subscription.withdrawalClaimedAt) {
      const outcome = await this.finishWithdrawal(subscription);
      if (outcome === 'failed') this.withdrawalNotCompleted();
      if (outcome === 'finished') {
        return this.planStatus.getBillingStatus(userId, profileId);
      }
    }

    // Claimed before anything is worked out, in one conditional write: an
    // add-on ended meanwhile in a plan that includes it is that end's to
    // refund, and this request does nothing more. Once claimed, its end in
    // a plan leaves the refund to this request while the claim holds, and the
    // plan is not changed for another: what is owed stays what is refunded.
    // One changed since it was read is not claimed either.
    const claimedAt = new Date();
    const running = {
      id: subscription.id,
      withdrawnAt: null,
      endedInPlanAt: null,
    };
    const { count: claimed } =
      await this.prisma.platformSubscription.updateMany({
        where: {
          ...running,
          planId: subscription.planId,
          billingInterval: subscription.billingInterval,
          ...noMoveHolds(claimedAt),
        },
        // A new withdrawal: what an earlier one left behind does not count.
        data: {
          withdrawalClaimedAt: claimedAt,
          withdrawalFinishedAt: null,
          withdrawalTries: null,
        },
      });
    if (claimed === 0) {
      const changing = await this.prisma.platformSubscription.count({
        where: running,
      });
      if (changing > 0) refuseChangeInProgress();
      return this.planStatus.getBillingStatus(userId, profileId);
    }
    const owed = await this.withdrawalRefundOwed(subscription).catch(
      async (err: unknown) => {
        // Refused: nothing is withdrawn now, and the row keeps the claim it
        // had: an earlier request may have stopped half-way, and what it left
        // is still to be finished.
        await this.prisma.platformSubscription.updateMany({
          where: { id: subscription.id, withdrawalClaimedAt: claimedAt },
          data: { withdrawalClaimedAt: subscription.withdrawalClaimedAt },
        });
        throw err;
      },
    );
    const settled = await this.settleWithdrawal(subscription, owed, {
      endedAt: owed.endedAt,
    }).catch(async (err: unknown) => {
      // Another request at the same time may have let the claim go: without
      // one, what this left half-way would never be finished.
      await this.prisma.platformSubscription.updateMany({
        where: { ...running, withdrawalClaimedAt: null },
        data: { withdrawalClaimedAt: claimedAt },
      });
      throw err;
    });
    await this.recordWithdrawal(subscription, owed, settled);
    return this.planStatus.getBillingStatus(userId, profileId);
  }

  // The withdrawals that stopped half-way, once the provider has ended the
  // plan: the person finds no plan to withdraw from any more, so what is left
  // to refund is refunded here, and they are told. The ones looked at longest
  // ago first, so one that keeps failing never holds up the others.
  @Cron(CronExpression.EVERY_HOUR)
  async finishWithdrawals(limit = 25): Promise<number> {
    const unfinished = await this.prisma.platformSubscription.findMany({
      where: {
        ...UNFINISHED_WITHDRAWAL,
        withdrawalClaimedAt: {
          lt: new Date(Date.now() - WITHDRAWAL_CLAIM_MS),
        },
      },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
    let finished = 0;
    for (const subscription of unfinished) {
      if ((await this.finishWithdrawal(subscription, true)) === 'finished') {
        finished++;
      }
    }
    return finished;
  }

  // Finishes a withdrawal as it stood when the provider ended the plan. A plan
  // still running there, or ended later by something else, was never withdrawn
  // from (the person was told so), and a claim made after the 14 days was
  // refused: these are let go, once no request can still be at work on them.
  // Never throws: a failure is tried again on the next run of the job, which
  // leaves it to the team, told once, when its tries end or it is too old.
  private async finishWithdrawal(
    subscription: PlatformSubscription,
    byJob = false,
  ): Promise<'finished' | 'let go' | 'failed'> {
    // Only claimed rows come here (UNFINISHED_WITHDRAWAL).
    const claimedAt = subscription.withdrawalClaimedAt as Date;
    const tries = (subscription.withdrawalTries ?? 0) + 1;
    const tooOld = Date.now() - claimedAt.getTime() > WITHDRAWAL_TOO_OLD_MS;
    let leftToTeam = byJob && tries >= WITHDRAWAL_TRIES;
    // What the team needs to finish it by hand.
    let ended = false;
    let owes: object | 'unknown' = 'unknown';
    try {
      const current = await this.stripeSubscriptions.getSubscription(
        subscription.stripeSubscriptionId,
      );
      const startedAt =
        subscription.providerStartedAt ?? subscription.createdAt;
      const endedAt = current.ended_at
        ? current.ended_at * 1000
        : claimedAt.getTime();
      if (
        !ENDED_AT_PROVIDER.includes(current.status) ||
        endedAt > claimedAt.getTime() + WITHDRAWAL_CLAIM_MS ||
        !withdrawalOpen(
          subscription.contractStartedAt ?? startedAt,
          claimedAt.getTime(),
        )
      ) {
        await this.prisma.platformSubscription.updateMany({
          where: {
            id: subscription.id,
            withdrawalClaimedAt: {
              equals: claimedAt,
              lt: new Date(Date.now() - WITHDRAWAL_CLAIM_MS),
            },
          },
          data: { withdrawalClaimedAt: null },
        });
        return 'let go';
      }
      ended = true;
      if (tooOld) leftToTeam = true;
      const owed = {
        ...(await this.unusedPartOwed(subscription, endedAt)),
        startedAt,
      };
      // The total includes what was paid from the balance, with no payment.
      owes = {
        totalCents: owed.refundCents + owed.owedByStaffCents,
        payments: [
          {
            paymentIntentId: owed.paymentIntentId,
            refundCents: owed.refundCents,
          },
          ...owed.earlier,
        ],
      };
      if (tooOld) {
        throw new Error('Started too long ago to be refunded on its own');
      }
      const settled = await this.settleWithdrawal(subscription, owed, {
        endedAt,
      });
      await this.recordWithdrawal(subscription, owed, settled);
      return 'finished';
    } catch (err) {
      this.logger.warn(
        `The withdrawal of subscription ${subscription.id} is still not finished (${classifyStripeError(err)})`,
      );
      // The tries are the job's: asking again uses none of them up.
      if (!byJob) return 'failed';
      if (leftToTeam) {
        Sentry.captureMessage(
          `The withdrawal of subscription ${subscription.id} is left to staff: check whether it was already paid back before refunding it`,
          {
            level: 'error',
            tags: { area: 'plan-withdrawal' },
            fingerprint: ['plan-withdrawal-unfinished', subscription.id],
            extra: {
              platformSubscriptionId: subscription.id,
              stripeSubscriptionId: subscription.stripeSubscriptionId,
              askedAt: claimedAt.toISOString(),
              why: tooOld ? 'asked for too long ago' : 'every try failed',
              owes,
            },
          },
        );
      }
      await this.prisma.platformSubscription
        .updateMany({
          // Never on a withdrawal asked for again meanwhile.
          where: {
            id: subscription.id,
            withdrawnAt: null,
            withdrawalClaimedAt: claimedAt,
          },
          data: {
            withdrawalTries: tries,
            ...(leftToTeam && { withdrawalFinishedAt: new Date() }),
            // Ended at the provider, whether or not its notice ever came.
            ...(leftToTeam &&
              ended && { status: SubscriptionStatus.CANCELLED }),
          },
        })
        .catch(() => undefined);
      if (leftToTeam && ended && subscription.userId)
        await this.syncBenefitsOfWithdrawn(subscription.userId);
      return 'failed';
    }
  }

  // Writes down a withdrawal settled at the provider, once, and tells the
  // team what it owes and the payer what was refunded.
  private async recordWithdrawal(
    subscription: PlatformSubscription,
    owed: {
      refundCents: number;
      owedByStaffCents: number;
      paymentIntentId: string | null;
      startedAt: Date;
    },
    { refunds, refundedCents, currency, refused }: SettledWithdrawal,
  ): Promise<void> {
    // What the cards could not take is the team's to pay back.
    const owedByStaffCents = Math.max(
      0,
      owed.owedByStaffCents + owed.refundCents - refundedCents,
    );
    const now = new Date();
    const { count } = await this.prisma.platformSubscription.updateMany({
      // Never on an add-on whose end in a plan has recorded the refunds
      // (a request that outlived its claim): each refund is recorded once.
      where: {
        id: subscription.id,
        withdrawnAt: null,
        endedInPlanSettledAt: null,
      },
      data: {
        withdrawnAt: now,
        withdrawalRefundCents: refundedCents,
        withdrawalRefundId: refunds.length ? refunds.join(',') : null,
        withdrawalOwedByStaffCents: owedByStaffCents,
        withdrawalFinishedAt: now,
        providerStartedAt: owed.startedAt,
        status: SubscriptionStatus.CANCELLED,
      },
    });
    // Marked by another request at the same time: that one tells everyone.
    if (count === 0) return;

    if (subscription.userId)
      await this.syncBenefitsOfWithdrawn(subscription.userId);
    if (owedByStaffCents > 0) {
      const message = `Plan withdrawal of subscription ${subscription.id}: ${owedByStaffCents} cents are owed by staff`;
      this.logger.warn(message);
      Sentry.captureMessage(message, {
        level: 'warning',
        tags: { area: 'plan-withdrawal' },
        fingerprint: ['plan-withdrawal-owed', subscription.id],
        extra: {
          platformSubscriptionId: subscription.id,
          stripeSubscriptionId: subscription.stripeSubscriptionId,
          paymentIntentId: owed.paymentIntentId,
          refundIds: refunds,
          refusedPaymentIntentIds: refused,
          owedByStaffCents,
        },
      });
    }
    await this.emailWithdrawal(
      subscription,
      refundedCents,
      currency,
      owedByStaffCents,
    );
  }

  private withdrawalNotCompleted(): never {
    throw new AppException(
      ErrorCode.PAYMENT_PROVIDER_UNAVAILABLE,
      HttpStatus.SERVICE_UNAVAILABLE,
      'The withdrawal could not be completed right now. Try again in a moment.',
    );
  }

  // Ends the plan at the provider, voids its open invoices and refunds the
  // unused part to the card: from the last payment and, when a change of plan
  // took off what an earlier one had paid, from that one too. When a step
  // fails nothing is marked: it is reported, and the person is told to try
  // again, which finishes it. A payment that can no longer be refunded is left
  // to staff; one the provider does not answer about is never taken for not
  // refunded.
  private async settleWithdrawal(
    subscription: { id: string; stripeSubscriptionId: string },
    owed: {
      refundCents: number;
      paymentIntentId: string | null;
      earlier: { paymentIntentId: string; refundCents: number }[];
    },
    // Set when it is finished later: when the plan ended, so a refund the team
    // made by hand since then, or just before ending it, counts.
    finishing: { endedAt?: number } = {},
  ): Promise<SettledWithdrawal> {
    const stripeSubscriptionId = subscription.stripeSubscriptionId;
    try {
      await endAtProvider(this.stripeSubscriptions, stripeSubscriptionId);
      await this.stripeSubscriptions.voidOpenInvoices(stripeSubscriptionId);
      const key = withdrawalRefundKey(stripeSubscriptionId);
      const parts = owed.earlier.map((part) => ({
        ...part,
        idempotencyKey: `${key}-${part.paymentIntentId}`,
      }));
      if (owed.refundCents > 0 && owed.paymentIntentId) {
        parts.unshift({
          paymentIntentId: owed.paymentIntentId,
          refundCents: owed.refundCents,
          idempotencyKey: key,
        });
      }
      const made: SubscriptionPaymentRefund[] = [];
      const refused: string[] = [];
      for (const part of parts) {
        try {
          made.push(
            await this.stripeRefunds.refundSubscriptionPayment({
              paymentIntentId: part.paymentIntentId,
              amountInCents: part.refundCents,
              idempotencyKey: part.idempotencyKey,
              metadata: {
                reason: 'withdrawal',
                platformSubscriptionId: subscription.id,
              },
              ...(finishing.endedAt && {
                countSince: new Date(finishing.endedAt - WITHDRAWAL_CLAIM_MS),
              }),
            }),
          );
        } catch (err) {
          if (!refundRefusedForGood(err)) throw err;
          refused.push(part.paymentIntentId);
          this.logger.warn(
            `A payment of subscription ${subscription.id} could not be refunded (${classifyStripeError(err)}); it is left to staff`,
          );
        }
      }
      const given = made.flatMap(({ refund }) => (refund ? [refund] : []));
      return {
        refunds: given.map((refund) => refund.id),
        refundedCents: made.reduce((sum, one) => sum + one.refundedCents, 0),
        currency: given[0]?.currency ?? null,
        refused,
      };
    } catch (err) {
      this.logger.error(
        `Withdrawal of subscription ${subscription.id} could not be settled at the provider (${classifyStripeError(err)}); the person can try again`,
      );
      Sentry.captureException(err, {
        tags: { area: 'plan-withdrawal' },
        fingerprint: ['plan-withdrawal-unsettled', subscription.id],
        extra: {
          platformSubscriptionId: subscription.id,
          stripeSubscriptionId,
          paymentIntentId: owed.paymentIntentId,
          refundCents: owed.refundCents,
        },
      });
      this.withdrawalNotCompleted();
    }
  }

  // Tells the payer the plan was withdrawn and what was refunded. Best
  // effort: the withdrawal already stands.
  private async emailWithdrawal(
    subscription: {
      id: string;
      userId: string | null;
      profileId: string | null;
    },
    refundedCents: number,
    refundCurrency: string | null,
    owedByStaffCents: number,
  ): Promise<void> {
    try {
      const [payer, withdrawn, profile] = await Promise.all([
        subscription.userId
          ? this.prisma.user.findUnique({
              where: { id: subscription.userId },
              select: { email: true },
            })
          : null,
        // The plan as the row says it now: a change just paid may have
        // reached it with this withdrawal.
        this.prisma.platformSubscription.findUnique({
          where: { id: subscription.id },
          select: { plan: { select: { name: true, currency: true } } },
        }),
        subscription.profileId
          ? this.prisma.profile.findUnique({
              where: { id: subscription.profileId },
              select: { username: true },
            })
          : null,
      ]);
      const plan = withdrawn?.plan;
      if (payer?.email && plan) {
        await this.emailService.sendPlanWithdrawnEmail(
          payer.email,
          plan.name,
          profile?.username ?? '',
          refundedCents,
          refundCurrency ?? plan.currency,
          owedByStaffCents,
        );
      }
    } catch (err) {
      this.logger.error('Failed to send the plan withdrawn email', err);
    }
  }

  // What a withdrawal from now owes: the refund for the unused part, in
  // cents, the invoice and payment it is refunded from, and when the plan
  // was bought at the provider. Refuses after the 14 days, and a plan paid
  // from the customer's balance or a credit (staff refund those). Nothing is
  // changed here.
  private async withdrawalRefundOwed(subscription: {
    id: string;
    stripeSubscriptionId: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    providerStartedAt: Date | null;
    contractStartedAt: Date | null;
    billingInterval: string;
    planId: string;
  }): Promise<{
    refundCents: number;
    owedByStaffCents: number;
    invoiceId: string | null;
    paymentIntentId: string | null;
    earlier: { paymentIntentId: string; refundCents: number }[];
    startedAt: Date;
    endedAt?: number;
  }> {
    const stripeSubscriptionId = subscription.stripeSubscriptionId;
    // From the purchase at the provider: the row is written when its notice
    // is processed, which can be hours later. Read from the provider for a
    // row written before the start was kept.
    const startedAt =
      subscription.providerStartedAt ??
      (await this.planStatus
        .keepProviderStart(subscription)
        .catch((err: unknown) =>
          this.sync.refusedByProvider(stripeSubscriptionId, err),
        ));
    // The 14 days count from the purchase, or from the move to the yearly
    // price or to a higher-priced plan, a new contract.
    let windowFrom = subscription.contractStartedAt ?? startedAt;
    const now = Date.now();
    // A move just paid whose notice is not processed yet: the row is still
    // what it was. The provider is read and the row brought in line, so what
    // was just paid can be withdrawn from, by its own name. When the provider
    // cannot answer, the row as it is decides.
    const current = await this.sync
      .currentSubscription({
        id: stripeSubscriptionId,
      } as StripeSubscriptionState)
      .catch(() => null);
    const movedToYearly =
      subscription.billingInterval === 'month' &&
      !!current &&
      subscriptionInterval(current) === 'year';
    const movedToPlan = current?.metadata?.[MOVED_TO_PLAN_KEY];
    if (
      current &&
      (movedToYearly || (movedToPlan && movedToPlan !== subscription.planId))
    ) {
      await this.sync.applyStripeSubscription(current);
      const moved = await this.prisma.platformSubscription.findFirst({
        where: { id: subscription.id },
        select: { contractStartedAt: true },
      });
      windowFrom = moved?.contractStartedAt ?? windowFrom;
    }
    if (!withdrawalOpen(windowFrom, now)) {
      const deadline = withdrawalDeadline(windowFrom);
      throw AppException.BadRequest(
        ErrorCode.WITHDRAWAL_PERIOD_ENDED,
        `The 14 days to withdraw from this plan ended on ${deadline.toISOString().slice(0, 10)}. It can still be cancelled at the end of its period.`,
        { deadline: deadline.toISOString() },
      );
    }

    // Already ended at the provider, with its notice still to come: what was
    // unused then, and what the team refunded since counts.
    const endedAt =
      current?.ended_at && ENDED_AT_PROVIDER.includes(current.status)
        ? current.ended_at * 1000
        : undefined;
    return {
      ...(await this.unusedPartOwed(subscription, endedAt ?? now)),
      startedAt,
      endedAt,
    };
  }

  // What the unused part of the period last paid for a subscription comes
  // to at `now`: refunded to the card of that payment as far as it goes, then
  // to the earlier payments a change of plan took off what they had paid for,
  // and the rest (paid from the customer's balance or a credit) owed by staff,
  // in cents, with the invoice and payment it is refunded from. Nothing when
  // nothing was paid. Nothing is changed here.
  private async unusedPartOwed(
    subscription: {
      stripeSubscriptionId: string;
      currentPeriodStart: Date;
      currentPeriodEnd: Date;
    },
    now: number,
  ): Promise<{
    refundCents: number;
    owedByStaffCents: number;
    invoiceId: string | null;
    paymentIntentId: string | null;
    earlier: { paymentIntentId: string; refundCents: number }[];
  }> {
    const invoice = await this.stripeSubscriptions.latestPaidInvoice(
      subscription.stripeSubscriptionId,
    );
    const owed = unusedPartOfInvoice(invoice, subscription, now);
    return {
      ...owed,
      earlier:
        owed.creditLeftCents > 0
          ? await this.earlierPayments(
              subscription.stripeSubscriptionId,
              owed.invoiceId,
              owed.creditLeftCents,
            )
          : [],
    };
  }

  // The payments a credit taken off an invoice came from, newest first, and
  // how much of `cents` each can give back: that of the invoice before it
  // and, when that one had a credit taken off too, the ones before.
  private async earlierPayments(
    stripeSubscriptionId: string,
    invoiceId: string | null,
    cents: number,
  ): Promise<{ paymentIntentId: string; refundCents: number }[]> {
    const paid =
      await this.stripeSubscriptions.paidInvoices(stripeSubscriptionId);
    const parts: { paymentIntentId: string; refundCents: number }[] = [];
    let left = cents;
    for (const invoice of paid.slice(
      paid.findIndex(({ id }) => id === invoiceId) + 1,
    )) {
      const refundCents = Math.min(left, invoice.paidCents);
      if (invoice.paymentIntentId && refundCents > 0) {
        parts.push({ paymentIntentId: invoice.paymentIntentId, refundCents });
        left -= refundCents;
      }
      if (left <= 0 || !invoice.creditCents) break;
    }
    return parts;
  }

  // Syncs the benefits of the payer of a withdrawn plan. A failure is
  // logged and never holds back the rest: every attempt syncs them again.
  private async syncBenefitsOfWithdrawn(userId: string) {
    try {
      await this.usersService.syncUserTier(userId);
    } catch (err) {
      this.logger.error('Failed to stop the benefits of a withdrawn plan', err);
    }
  }
}
