import type { PaymentAlertEvent } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import { dayOf } from '../ad-campaigns/ad-schedule.js';
import { adAccessWithdrawalOf } from '../common/ads/ad-access.js';
import {
  type AdBudgetRaise,
  budgetRaisesOf,
} from '../common/ads/ad-budget-raise.js';
import {
  closeAdPayments,
  LIVE_AD_PAYMENT,
  paymentsItLivesOn,
} from '../common/ads/ad-live-payments.js';
import { unspentWithVat } from '../common/ads/ad-refund.js';
import {
  askForReview,
  hasAddressToCheck,
  holdAdCampaign,
  RUNNING_AD_CAMPAIGN,
  settleAdReview,
} from '../common/ads/ad-review.js';
import {
  closeLeft,
  owedByHand,
  PAID_SELECT,
  transferredFor,
} from '../common/payments/hand-refunds.js';
import { bankSideOf } from '../common/payments/payment-disputes.js';
import {
  refundFailedReason,
  STOPPED_BY_DISPUTE,
} from '../common/payments/refund-errors.js';
import type { PrismaService } from '../prisma/prisma.service.js';

// The metadata.type of the checkout of an advertising campaign.
export const AD_CAMPAIGN_CHECKOUT = 'AD_CAMPAIGN';

// Disputes that no longer stop the person from buying: won, given back
// before they counted, or only an inquiry of the bank. One lost leaves what
// was shown unpaid, until staff settle it with the person.
const SETTLED_DISPUTES = [
  'won',
  'prevented',
  'warning_needs_response',
  'warning_under_review',
  'warning_closed',
];

// Whether the bank took back, or may take back, an advertising payment of
// the person: they buy nothing more until that is settled.
export async function hasUnsettledAdDispute(
  db: Pick<Prisma.TransactionClient, 'paymentDispute'>,
  userId: string,
): Promise<boolean> {
  const dispute = await db.paymentDispute.findFirst({
    where: {
      status: { notIn: SETTLED_DISPUTES },
      settledAt: null,
      transaction: { type: 'AD_CAMPAIGN_PAYMENT', senderId: userId },
    },
    select: { id: true },
  });
  return dispute !== null;
}

// What staff are told of a payment; the ones they must give back end so.
export type PaymentAlert = PaymentAlertEvent['payload'];
export const TO_REFUND = ' to refund';

const stripeId = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : value?.id;

// Records a campaign's checkout once it is paid: the payment, its line in
// the ledger, and the campaign sent to review or its budgets made larger,
// together or not at all. The money is recorded even when the campaign cannot
// take it (erased meanwhile, no longer a draft, over before its budget grew,
// paid with another amount, or by a person whose other payment the bank
// disputes since the page was opened, or staff withdrew their access to
// advertising): the payment is then NOT_APPLIED, and is
// refunded whole. What was refunded of it already is
// written with it, so a payment given back never starts its campaign.
// Answers what staff are to be told, kept with the payment until they are;
// null for a notice that comes again, which changes nothing.
export function recordAdPayment(
  prisma: Pick<PrismaService, '$transaction'>,
  session: Stripe.Checkout.Session,
  refundedCents: number,
): Promise<PaymentAlert | null> {
  const stripePaymentIntentId = stripeId(session.payment_intent) ?? session.id;
  const paymentId = session.metadata?.adPaymentId;
  const vatCents = session.total_details?.amount_tax ?? 0;
  const totalCents = session.amount_total ?? 0;
  const currency = (session.currency ?? 'eur').toUpperCase();
  const givenBack = totalCents > 0 && refundedCents >= totalCents;

  return prisma.$transaction(async (tx) => {
    // Everything is read once the campaign is held, so two notices of the
    // same payment take turns.
    await holdPayerOf(tx, paymentId);
    const campaignId = await holdCampaignOf(tx, paymentId);
    const recorded = await tx.transaction.findUnique({
      where: { stripePaymentIntentId },
      select: { id: true },
    });
    if (recorded) return null;

    const payment = paymentId
      ? await tx.adCampaignPayment.findUnique({
          where: { id: paymentId },
          select: {
            id: true,
            status: true,
            userId: true,
            budgetCents: true,
            budgetRaises: true,
            currency: true,
            billingCountry: true,
            billingPostalCode: true,
            campaign: { select: { status: true, disputedAt: true } },
          },
        })
      : null;
    const raises = payment ? budgetRaisesOf(payment) : [];
    const isRaise = raises.length > 0;
    const applies =
      !!campaignId &&
      payment?.status === 'PENDING' &&
      !!payment.campaign &&
      (isRaise
        ? // Given back already, the campaign goes on with the budget it had.
          !givenBack &&
          !payment.campaign.disputedAt &&
          isRunning(payment.campaign.status) &&
          (await stillFit(tx, campaignId, raises))
        : payment.campaign.status === 'DRAFT') &&
      payment.budgetCents === totalCents - vatCents &&
      payment.currency === currency &&
      !(
        payment.userId &&
        ((await hasUnsettledAdDispute(tx, payment.userId)) ||
          (await adAccessWithdrawalOf(tx, payment.userId)))
      );

    if (payment) {
      const paidBudgetCents = totalCents - vatCents;
      await tx.adCampaignPayment.update({
        where: { id: payment.id },
        data: {
          // What was paid, not what was asked for: the VAT that goes back with
          // it is worked out from here.
          ...(!applies && {
            budgetCents: paidBudgetCents,
            refundBudgetCents: paidBudgetCents,
            ...((givenBack || paidBudgetCents <= 0) && {
              closedAt: new Date(),
            }),
          }),
          status: applies ? 'PAID' : 'NOT_APPLIED',
          vatCents,
          totalCents,
          paidAt: new Date(),
          // The page it was paid on, also when the request that made it
          // stopped before writing it down.
          checkoutSessionId: session.id,
        },
      });
    }
    if (applies && isRaise) {
      await raiseBudgets(tx, raises);
      await reviewNewAddress(tx, campaignId, { ...payment, vatCents });
    } else if (applies) {
      await tx.adCampaign.update({
        where: { id: campaignId },
        // It lives on this payment now: a dispute of one given back before
        // no longer stops it.
        data: {
          status: givenBack ? 'CANCELLED' : 'IN_REVIEW',
          disputedAt: null,
          spentCents: 0,
        },
      });
      await tx.adSet.updateMany({
        where: { campaignId },
        data: {
          viewCount: 0,
          spentCents: 0,
          spendDay: null,
          spentTodayCents: 0,
        },
      });
      // An ad approved before, whose campaign is paid again, needs no new
      // review, unless this payment brings an address to check.
      if (!givenBack) {
        const { billingCountry } = payment;
        await askForReview(
          tx,
          {
            adSet: { campaignId },
            ...(!hasAddressToCheck({ billingCountry, vatCents }) && {
              reviewStatus: { not: 'APPROVED' },
            }),
          },
          'IN_REVIEW',
        );
        await settleAdReview(tx, campaignId);
      }
    }
    // Without VAT it is one more thing to look at before the campaign is
    // approved: the postal code that decides it is the advertiser's own
    // word. The country tells it from a sale that never has VAT.
    const noVat = vatCents
      ? ''
      : `, without VAT (${payment?.billingCountry ?? 'country unknown'})`;
    // One of no payment we know is refunded by nobody but staff.
    let outcome = '';
    if (!givenBack && !payment) outcome = TO_REFUND;
    else if (!givenBack && !applies) outcome = ' not applied';
    const alert: PaymentAlert = {
      eventType: `Ad Campaign Payment${outcome}`,
      amount: totalCents,
      currency: currency.toLowerCase(),
      description: `Ad payment ID: ${paymentId}${noVat}`,
    };
    await tx.transaction.create({
      data: {
        type: 'AD_CAMPAIGN_PAYMENT',
        amount: totalCents,
        vatCents,
        currency,
        status: givenBack ? 'REFUNDED' : 'COMPLETED',
        refundedCents: Math.min(refundedCents, totalCents),
        senderId: payment?.userId ?? null,
        adPaymentId: payment?.id ?? null,
        stripePaymentIntentId,
        description: `Ad campaign checkout ${session.id}`,
        pendingAlert: JSON.stringify(alert),
      },
    });
    return alert;
  });
}

const isRunning = (status: string) =>
  (RUNNING_AD_CAMPAIGN as readonly string[]).includes(status);

// Whether the ad sets have the budgets the payment was asked for with, and
// days left to spend the larger ones. One day may have ended while its page
// was open: what was charged for it is still budget of the ad set, spent on
// the days left or given back.
async function stillFit(
  tx: Prisma.TransactionClient,
  campaignId: string,
  raises: AdBudgetRaise[],
): Promise<boolean> {
  const adSets = await tx.adSet.findMany({
    where: { campaignId, id: { in: raises.map(({ adSetId }) => adSetId) } },
    select: { id: true, budgetCents: true, endsOn: true },
  });
  const today = dayOf(new Date());
  return raises.every(({ adSetId, fromCents }) =>
    adSets.some(
      (adSet) =>
        adSet.id === adSetId &&
        adSet.budgetCents === fromCents &&
        adSet.endsOn >= today,
    ),
  );
}

async function raiseBudgets(
  tx: Prisma.TransactionClient,
  raises: AdBudgetRaise[],
): Promise<void> {
  for (const { adSetId, toCents, notChargedCents } of raises) {
    await tx.adSet.update({
      where: { id: adSetId },
      data: {
        budgetCents: toCents,
        notChargedCents: { increment: notChargedCents },
      },
    });
  }
}

// A larger budget needs no new review, unless it was charged no VAT for a
// postal code of Spain that no other payment of the campaign brought: staff
// check that address before its ads go on.
async function reviewNewAddress(
  tx: Prisma.TransactionClient,
  campaignId: string,
  payment: {
    id: string;
    billingCountry: string;
    billingPostalCode: string | null;
    vatCents: number;
  },
): Promise<void> {
  if (!hasAddressToCheck(payment)) return;
  const others = await tx.adCampaignPayment.findMany({
    where: { campaignId, id: { not: payment.id }, ...LIVE_AD_PAYMENT },
    select: { billingCountry: true, billingPostalCode: true, vatCents: true },
  });
  const isKnown = others.some(
    (other) =>
      hasAddressToCheck(other) &&
      other.billingPostalCode === payment.billingPostalCode,
  );
  if (isKnown) return;
  await askForReview(
    tx,
    // One that waits is sent again too: whoever is looking at it has not seen
    // this address.
    { adSet: { campaignId }, reviewStatus: { not: 'REJECTED' } },
    'IN_REVIEW',
  );
  await settleAdReview(tx, campaignId);
}

// The person who pays is held before the campaign, the order in which staff
// withdraw the access to advertising: the payment is either seen by it, or
// finds the withdrawal.
async function holdPayerOf(
  tx: Prisma.TransactionClient,
  paymentId: string | undefined,
): Promise<void> {
  if (!paymentId) return;
  const payment = await tx.adCampaignPayment.findUnique({
    where: { id: paymentId },
    select: { userId: true },
  });
  if (!payment?.userId) return;
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${payment.userId} FOR SHARE`;
}

// Holds the campaign of a payment until the transaction ends, as every write
// to a campaign does.
async function holdCampaignOf(
  tx: Prisma.TransactionClient,
  paymentId: string | undefined,
): Promise<string | null> {
  if (!paymentId) return null;
  const payment = await tx.adCampaignPayment.findUnique({
    where: { id: paymentId },
    select: { campaignId: true },
  });
  if (!payment?.campaignId) return null;
  await holdAdCampaign(tx, payment.campaignId);
  return payment.campaignId;
}

// Nobody paid on the page of a campaign: its draft may change again.
export async function expireAdPayment(
  prisma: Pick<PrismaService, 'adCampaignPayment'>,
  paymentId: string,
): Promise<void> {
  await prisma.adCampaignPayment.updateMany({
    where: { id: paymentId, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
}

// What the bank, or a full refund, does to a payment and to the campaign it
// paid for:
// - disputed: it stops while the dispute is open.
// - won: it goes on, with what staff decided of its ads meanwhile.
// - lost, refunded: it is over. Lost, it stays marked as disputed, and
//   nothing of the payment is owed any more; when the bank took back only a
//   part, staff work out the rest.
// Only the payments it lives on do anything to the campaign, the ones that made
// its budget larger included: one it did not take, or one given back before it
// was paid again, no longer pays for it.
export async function followAdPayment(
  tx: Prisma.TransactionClient,
  adPaymentId: string,
  what: 'disputed' | 'won' | 'lost' | 'refunded',
  lostInPart = false,
): Promise<boolean> {
  // Held whatever happened, so an appeal decided at the same moment sees
  // what became of the payment, or is seen here.
  const campaignId = await holdCampaignOf(tx, adPaymentId);
  const toStaff = await settleRefundOf(tx, adPaymentId, what, lostInPart);
  if (!campaignId) return toStaff;
  const livesOn = await paymentsItLivesOn(tx, campaignId);
  if (!livesOn.includes(adPaymentId)) return toStaff;

  if (what === 'won') {
    // It goes on once the bank disputes none of them.
    const others = livesOn.filter((id) => id !== adPaymentId);
    if (await isAnyDisputed(tx, others)) return toStaff;
    await tx.adCampaign.update({
      where: { id: campaignId },
      data: { disputedAt: null },
    });
    await settleAdReview(tx, campaignId);
    return toStaff;
  }
  if (what === 'disputed' || what === 'lost') {
    await tx.adCampaign.updateMany({
      where: { id: campaignId, disputedAt: null },
      data: { disputedAt: new Date() },
    });
  }
  if (what === 'lost' || what === 'refunded') {
    await tx.adCampaign.updateMany({
      where: { id: campaignId, status: { in: [...RUNNING_AD_CAMPAIGN] } },
      data: { status: 'CANCELLED' },
    });
  }
  // What it had not spent is written down now that it is over: paid again, the
  // campaign counts from zero, and nobody could tell what is owed if that
  // refund fails, or the bank decides for us, later.
  if (!toStaff) {
    if (what === 'lost' || what === 'refunded') {
      await closeAdPayments(tx, campaignId, adPaymentId);
    }
    return false;
  }
  // Taken back in part, staff are asked for the rest only if some of it is
  // still owed.
  await closeAdPayments(tx, campaignId);
  const { owedCents, unspentCents } = await owedOf(tx, adPaymentId);
  if (owedCents > 0) return true;
  await closeLeft(tx, { promotionId: null, adPaymentId }, unspentCents);
  return false;
}

// What a payment did not spend, and how much of it has not been given back, by
// a refund or by the bank.
async function owedOf(
  tx: Prisma.TransactionClient,
  adPaymentId: string,
): Promise<{ owedCents: number; unspentCents: number; isSettled: boolean }> {
  const payment = await tx.adCampaignPayment.findUniqueOrThrow({
    where: { id: adPaymentId },
    select: {
      budgetCents: true,
      totalCents: true,
      refundBudgetCents: true,
      refundWaivedCents: true,
    },
  });
  const paid = await tx.transaction.findFirst({
    where: { adPaymentId, amount: { gt: 0 } },
    select: PAID_SELECT,
  });
  const unspentCents =
    unspentWithVat(payment) - (payment.refundWaivedCents ?? 0);
  const transferredCents = await transferredFor(tx, {
    promotionId: null,
    adPaymentId,
  });
  const owedCents = owedByHand(
    unspentCents,
    transferredCents,
    paid,
    await bankSideOf(tx, paid?.stripePaymentIntentId),
  );
  // Given back in part already, or given up: only staff know what is left, as
  // the app refunds the whole.
  const isSettled =
    (paid?.refundedCents ?? 0) + transferredCents > 0 ||
    payment.refundWaivedCents !== null;
  return { owedCents, unspentCents, isSettled };
}

async function isAnyDisputed(
  tx: Prisma.TransactionClient,
  adPaymentIds: string[],
): Promise<boolean> {
  if (adPaymentIds.length === 0) return false;
  const dispute = await tx.paymentDispute.findFirst({
    where: {
      status: { notIn: SETTLED_DISPUTES },
      transaction: { adPaymentId: { in: adPaymentIds } },
    },
    select: { id: true },
  });
  return dispute !== null;
}

// What a dispute leaves of the refund of a payment, also of one whose
// campaign was erased. Answers whether staff have to be told to work out what
// else to give back: once for each payment.
async function settleRefundOf(
  tx: Prisma.TransactionClient,
  adPaymentId: string,
  what: 'disputed' | 'won' | 'lost' | 'refunded',
  lostInPart: boolean,
): Promise<boolean> {
  const owed = { id: adPaymentId, closedAt: null };
  if (what === 'won') {
    // Refused because of the dispute, it is due again.
    await tx.adCampaignPayment.updateMany({
      where: { ...owed, refundSkippedReason: STOPPED_BY_DISPUTE },
      data: {
        refundAttempts: null,
        refundSkippedAt: null,
        refundSkippedReason: null,
      },
    });
    // Lost before, and decided for us since: what it did not spend is owed
    // again, unless it was given back meanwhile.
    const closedByLoss = {
      id: adPaymentId,
      closedAt: { not: null },
      refundedCents: null,
      refundBudgetCents: { gt: 0 },
    } satisfies Prisma.AdCampaignPaymentWhereInput;
    if ((await tx.adCampaignPayment.count({ where: closedByLoss })) === 0) {
      return false;
    }
    const { owedCents, isSettled } = await owedOf(tx, adPaymentId);
    if (owedCents === 0) return false;
    await tx.adCampaignPayment.updateMany({
      where: closedByLoss,
      data: {
        closedAt: null,
        refundAttempts: null,
        refundSkippedAt: isSettled ? new Date() : null,
        refundSkippedReason: isSettled ? refundFailedReason(false) : null,
      },
    });
    return isSettled;
  }
  if (what === 'refunded') {
    // Given back whole by hand, nothing more is owed. Our own refund closes
    // its payment itself, with its credit note.
    await tx.adCampaignPayment.updateMany({
      where: {
        ...owed,
        OR: [{ refundBudgetCents: null }, { refundSkippedAt: { not: null } }],
      },
      data: { closedAt: new Date() },
    });
  }
  if (what !== 'lost') return false;
  if (!lostInPart) {
    await tx.adCampaignPayment.updateMany({
      where: owed,
      data: { closedAt: new Date() },
    });
    return false;
  }
  const { count } = await tx.adCampaignPayment.updateMany({
    where: {
      ...owed,
      OR: [
        { refundSkippedAt: null },
        // Stopped by the dispute, nobody has settled it.
        { refundSkippedReason: STOPPED_BY_DISPUTE },
      ],
    },
    data: {
      refundSkippedAt: new Date(),
      refundSkippedReason: 'disputed_in_part',
    },
  });
  return count > 0;
}

// A refund of a payment that gave no money back: owed again, and left to staff
// unless it is due at once. Its credit note stands, so a new try finds that it
// failed and leaves it to staff too. Answers whether staff have to be told.
export async function undoAdRefund(
  tx: Prisma.TransactionClient,
  adPaymentId: string,
  {
    refundId,
    recorded,
    isStopped,
    isDue,
  }: {
    refundId: string;
    recorded: boolean;
    isStopped: boolean;
    isDue: boolean;
  },
): Promise<boolean> {
  const { count } = await tx.adCampaignPayment.updateMany({
    where: {
      id: adPaymentId,
      ...(!recorded && { refundId, closedAt: null, refundSkippedAt: null }),
    },
    data: {
      closedAt: null,
      refundedCents: null,
      refundClaimedAt: null,
      refundAttempts: null,
      refundSkippedAt: isDue ? null : new Date(),
      refundSkippedReason: isDue ? null : refundFailedReason(isStopped),
    },
  });
  if (count > 0) return !isDue;
  const payment = await tx.adCampaignPayment.findUnique({
    where: { id: adPaymentId },
    select: {
      refundId: true,
      refundBudgetCents: true,
      closedAt: true,
      refundSkippedAt: true,
    },
  });
  // Ours: told already, by the job that makes the refunds.
  if (payment?.refundId === refundId) return false;
  // Still to be given back, with no refund of ours known: the job finds how
  // it ended, and gives back what one made by hand did not. Any other was
  // made by hand, and nobody else would tell of it.
  const isLeftToTheJob =
    !!payment?.refundBudgetCents &&
    !payment.refundId &&
    !payment.closedAt &&
    !payment.refundSkippedAt;
  return !isLeftToTheJob;
}
