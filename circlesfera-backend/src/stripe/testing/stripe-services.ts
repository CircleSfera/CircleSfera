import type { ConfigService } from '@nestjs/config';
import type { SystemSettingsService } from '../../system-settings/system-settings.service.js';
import { StripeService } from '../stripe.service.js';
import { StripeCheckoutService } from '../stripe-checkout.service.js';
import { StripeRefundsService } from '../stripe-refunds.service.js';
import { StripeSubscriptionsService } from '../stripe-subscriptions.service.js';

/** The services of the payment provider, joined as the module joins them. */
export function stripeServices(
  config: ConfigService,
  systemSettings?: SystemSettingsService,
) {
  const provider = new StripeService(config);
  const checkout = new StripeCheckoutService(provider, systemSettings);
  return {
    provider,
    checkout,
    refunds: new StripeRefundsService(provider, checkout),
    subscriptions: new StripeSubscriptionsService(provider),
  };
}
