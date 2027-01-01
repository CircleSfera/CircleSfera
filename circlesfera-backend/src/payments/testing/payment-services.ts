import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PlanEmailsService } from '../../email/plan-emails.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StripeService } from '../../stripe/stripe.service.js';
import type { StripeCheckoutService } from '../../stripe/stripe-checkout.service.js';
import type { StripeRefundsService } from '../../stripe/stripe-refunds.service.js';
import type { StripeSubscriptionsService } from '../../stripe/stripe-subscriptions.service.js';
import type { IdentityVerificationService } from '../../users/identity-verification.service.js';
import type { UsersService } from '../../users/users.service.js';
import type { DisputeEventsService } from '../dispute-events.service.js';
import type { PaymentEventsService } from '../payment-events.service.js';
import { PaymentNoticesService } from '../payment-notices.service.js';
import { PaymentsService } from '../payments.service.js';
import { PlanChangeService } from '../plan-change.service.js';
import { PlanStatusService } from '../plan-status.service.js';
import { PlanWithdrawalService } from '../plan-withdrawal.service.js';
import type { RefundEventsService } from '../refund-events.service.js';
import { StudioAddOnService } from '../studio-add-on.service.js';
import { SubscriptionSyncService } from '../subscription-sync.service.js';

/** The services of the plans, joined as the module joins them, on fakes. */
export function paymentServices(fakes: {
  prisma: unknown;
  stripe?: unknown;
  email?: unknown;
  users?: unknown;
  identity?: unknown;
  paymentEvents?: unknown;
  events?: unknown;
}) {
  const prisma = fakes.prisma as PrismaService;
  // One fake stands for every part of the payment provider.
  const checkout = fakes.stripe as StripeCheckoutService;
  const refunds = fakes.stripe as StripeRefundsService;
  const subscriptions = fakes.stripe as StripeSubscriptionsService;
  const email = fakes.email as PlanEmailsService;
  const users = fakes.users as UsersService;
  const studioAddOn = new StudioAddOnService(prisma, refunds, subscriptions);
  const sync = new SubscriptionSyncService(
    prisma,
    subscriptions,
    email,
    users,
    studioAddOn,
  );
  const planStatus = new PlanStatusService(prisma, subscriptions, sync);
  return {
    studioAddOn,
    sync,
    planStatus,
    withdrawals: new PlanWithdrawalService(
      prisma,
      refunds,
      subscriptions,
      email,
      users,
      sync,
      planStatus,
    ),
    changes: new PlanChangeService(
      prisma,
      checkout,
      subscriptions,
      sync,
      planStatus,
    ),
    notices: new PaymentNoticesService(
      prisma,
      fakes.stripe as StripeService,
      refunds,
      subscriptions,
      email,
      users,
      fakes.identity as IdentityVerificationService,
      fakes.paymentEvents as PaymentEventsService,
      fakes.paymentEvents as RefundEventsService,
      fakes.paymentEvents as DisputeEventsService,
      studioAddOn,
      sync,
      fakes.events as EventEmitter2,
    ),
    payments: new PaymentsService(
      prisma,
      checkout,
      subscriptions,
      email,
      studioAddOn,
      sync,
      planStatus,
    ),
  };
}
