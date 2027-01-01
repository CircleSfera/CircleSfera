import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PlanEmailsService } from '../../email/plan-emails.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StripeService } from '../../stripe/stripe.service.js';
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
  const stripe = fakes.stripe as StripeService;
  const email = fakes.email as PlanEmailsService;
  const users = fakes.users as UsersService;
  const studioAddOn = new StudioAddOnService(prisma, stripe);
  const sync = new SubscriptionSyncService(
    prisma,
    stripe,
    email,
    users,
    studioAddOn,
  );
  const planStatus = new PlanStatusService(prisma, stripe, sync);
  return {
    studioAddOn,
    sync,
    planStatus,
    withdrawals: new PlanWithdrawalService(
      prisma,
      stripe,
      email,
      users,
      sync,
      planStatus,
    ),
    changes: new PlanChangeService(prisma, stripe, sync, planStatus),
    notices: new PaymentNoticesService(
      prisma,
      stripe,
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
      stripe,
      email,
      studioAddOn,
      sync,
      planStatus,
    ),
  };
}
