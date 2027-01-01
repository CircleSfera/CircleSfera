import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { StripeService } from './stripe.service.js';
import { StripeCheckoutService } from './stripe-checkout.service.js';
import { StripeRefundsService } from './stripe-refunds.service.js';
import { StripeSubscriptionsService } from './stripe-subscriptions.service.js';

@Module({
  imports: [ConfigModule],
  providers: [
    StripeService,
    StripeCheckoutService,
    StripeRefundsService,
    StripeSubscriptionsService,
  ],
  exports: [
    StripeService,
    StripeCheckoutService,
    StripeRefundsService,
    StripeSubscriptionsService,
  ],
})
export class StripeModule {}
