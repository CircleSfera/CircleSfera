import { ErrorCode } from '@circlesfera/shared';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { SystemSettingsModule } from '../system-settings/system-settings.module.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { StripeModule } from './stripe.module.js';
import { StripeService } from './stripe.service.js';
import { StripeCheckoutService } from './stripe-checkout.service.js';
import { StripeRefundsService } from './stripe-refunds.service.js';
import { StripeSubscriptionsService } from './stripe-subscriptions.service.js';

describe('StripeModule', () => {
  it('compiles and exports its parts', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            () => ({
              STRIPE_SECRET_KEY: 'sk_test_mock',
              STRIPE_WEBHOOK_SECRET: 'whsec_mock',
            }),
          ],
        }),
        StripeModule,
      ],
    }).compile();

    const stripeService = moduleRef.get<StripeService>(StripeService);
    expect(stripeService).toBeDefined();
    expect(stripeService.stripe).toBeDefined();
    for (const part of [
      StripeCheckoutService,
      StripeRefundsService,
      StripeSubscriptionsService,
    ]) {
      expect(moduleRef.get<object>(part)).toBeInstanceOf(part);
    }
  });

  // The setting is an optional dependency: without it nothing would fail,
  // and the pause would stop no payment.
  it('hears from the settings of the app that staff pause payments', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [() => ({ STRIPE_SECRET_KEY: 'sk_test_mock' })],
        }),
        SystemSettingsModule,
        StripeModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(SystemSettingsService)
      .useValue({ isEnabled: async () => false })
      .compile();
    // Nothing here may reach the provider.
    Object.assign(moduleRef.get(StripeService), { stripe: {} });

    await expect(
      moduleRef
        .get(StripeCheckoutService)
        .createCheckoutSession({ mode: 'payment' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.PAYMENTS_PAUSED });
  });
});
