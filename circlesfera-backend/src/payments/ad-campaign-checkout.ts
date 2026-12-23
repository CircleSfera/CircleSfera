import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import type { PrismaService } from '../prisma/prisma.service.js';

// The metadata.type of the checkout of an advertising campaign.
export const AD_CAMPAIGN_CHECKOUT = 'AD_CAMPAIGN';

// Disputes that no longer stop the person from buying: won, given back
// before they counted, or only an inquiry of the bank. One lost leaves what
// was shown unpaid.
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
      transaction: { type: 'AD_CAMPAIGN_PAYMENT', senderId: userId },
    },
    select: { id: true },
  });
  return dispute !== null;
}

// A campaign that is paid and not over: what stops it acts on these only.
const RUNNING = ['IN_REVIEW', 'ACTIVE', 'PAUSED'] as const;

export type RecordedAdPayment = {
  outcome: 'applied' | 'not_applied' | 'already_recorded';
  // Where the company said it is, when the payment is known.
  billingCountry?: string;
};

const stripeId = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : value?.id;

// Records a campaign's checkout once it is paid: the payment, its line in
// the ledger, and the campaign sent to review, together or not at all. The
// money is recorded even when the campaign cannot take it (erased meanwhile,
// no longer a draft, paid with another amount, or by a person whose other
// payment the bank disputes since the page was opened): the payment is then
// NOT_APPLIED, for staff to refund. A notice that comes again changes
// nothing.
export function recordAdPayment(
  prisma: Pick<PrismaService, '$transaction'>,
  session: Stripe.Checkout.Session,
): Promise<RecordedAdPayment> {
  const stripePaymentIntentId = stripeId(session.payment_intent) ?? session.id;
  const paymentId = session.metadata?.adPaymentId;
  const vatCents = session.total_details?.amount_tax ?? 0;
  const totalCents = session.amount_total ?? 0;
  const currency = (session.currency ?? 'eur').toUpperCase();

  return prisma.$transaction(async (tx) => {
    // Everything is read once the campaign is held, so two notices of the
    // same payment take turns.
    const campaignId = await holdCampaignOf(tx, paymentId);
    const recorded = await tx.transaction.findUnique({
      where: { stripePaymentIntentId },
      select: { id: true },
    });
    if (recorded) return { outcome: 'already_recorded' };

    const payment = paymentId
      ? await tx.adCampaignPayment.findUnique({
          where: { id: paymentId },
          select: {
            id: true,
            status: true,
            userId: true,
            budgetCents: true,
            currency: true,
            billingCountry: true,
            campaign: { select: { status: true } },
          },
        })
      : null;
    const applies =
      !!campaignId &&
      payment?.status === 'PENDING' &&
      payment.campaign?.status === 'DRAFT' &&
      payment.budgetCents === totalCents - vatCents &&
      payment.currency === currency &&
      !(payment.userId && (await hasUnsettledAdDispute(tx, payment.userId)));

    if (payment) {
      await tx.adCampaignPayment.update({
        where: { id: payment.id },
        data: {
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
    if (applies) {
      await tx.adCampaign.update({
        where: { id: campaignId },
        data: { status: 'IN_REVIEW' },
      });
    }
    await tx.transaction.create({
      data: {
        type: 'AD_CAMPAIGN_PAYMENT',
        amount: totalCents,
        vatCents,
        currency,
        status: 'COMPLETED',
        senderId: payment?.userId ?? null,
        adPaymentId: payment?.id ?? null,
        stripePaymentIntentId,
        description: `Ad campaign checkout ${session.id}`,
      },
    });
    return {
      outcome: applies ? 'applied' : 'not_applied',
      billingCountry: payment?.billingCountry,
    };
  });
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
  await tx.$queryRaw`SELECT id FROM "ad_campaigns" WHERE id = ${payment.campaignId} FOR UPDATE`;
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

// What the bank, or a full refund, does to the campaign a payment paid for:
// - disputed: it stops while the dispute is open.
// - won: it goes on as it was.
// - lost, refunded: it is over. Lost, it stays marked as disputed.
// A payment the campaign did not take does nothing to it.
export async function followAdPayment(
  prisma: Pick<PrismaService, 'adCampaign'>,
  adPaymentId: string,
  what: 'disputed' | 'won' | 'lost' | 'refunded',
): Promise<void> {
  const campaign = {
    payments: { some: { id: adPaymentId, status: 'PAID' } },
  } satisfies Prisma.AdCampaignWhereInput;
  if (what === 'disputed' || what === 'lost') {
    await prisma.adCampaign.updateMany({
      where: { ...campaign, disputedAt: null },
      data: { disputedAt: new Date() },
    });
  }
  if (what === 'won') {
    await prisma.adCampaign.updateMany({
      where: campaign,
      data: { disputedAt: null },
    });
  }
  if (what === 'lost' || what === 'refunded') {
    await prisma.adCampaign.updateMany({
      where: { ...campaign, status: { in: [...RUNNING] } },
      data: { status: 'CANCELLED' },
    });
  }
}
