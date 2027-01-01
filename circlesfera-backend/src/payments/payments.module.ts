import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import { UsersModule } from '../users/users.module.js';
import { DisputeEventsService } from './dispute-events.service.js';
import { PaymentEventsService } from './payment-events.service.js';
import { PaymentNoticesService } from './payment-notices.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PlanChangeService } from './plan-change.service.js';
import { PlanStatusService } from './plan-status.service.js';
import { PlanWithdrawalService } from './plan-withdrawal.service.js';
import { ProviderDeliveryWatchService } from './provider-delivery-watch.service.js';
import { RefundEventsService } from './refund-events.service.js';
import { RefundWatchService } from './refund-watch.service.js';
import { StudioAddOnService } from './studio-add-on.service.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';

@Module({
  imports: [PrismaModule, EmailModule, UsersModule, StripeModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    PaymentEventsService,
    RefundEventsService,
    DisputeEventsService,
    PlanWithdrawalService,
    PlanChangeService,
    PlanStatusService,
    PaymentNoticesService,
    SubscriptionSyncService,
    StudioAddOnService,
    ProviderDeliveryWatchService,
    RefundWatchService,
  ],
  exports: [PaymentEventsService, PaymentNoticesService],
})
export class PaymentsModule {}
