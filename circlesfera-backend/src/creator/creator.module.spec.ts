import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeService } from '../stripe/stripe.service.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { CreatorModule } from './creator.module.js';
import { TellPromotionsNotShownUseCase } from './use-cases/promotions/commands/tell-promotions-not-shown.use-case.js';

// What the application gives every module.
@Global()
@Module({
  providers: [
    { provide: CACHE_MANAGER, useValue: {} },
    { provide: SystemSettingsService, useValue: {} },
  ],
  exports: [CACHE_MANAGER, SystemSettingsService],
})
class EverywhereModule {}

// Figures and notifications without their queues. Each is reached only where
// the module that uses it imports it, as the real one.
@Module({
  providers: [{ provide: AnalyticsService, useValue: {} }],
  exports: [AnalyticsService],
})
class QuietAnalyticsModule {}

@Module({
  providers: [{ provide: NotificationsService, useValue: {} }],
  exports: [NotificationsService],
})
class QuietNotificationsModule {}

describe('CreatorModule', () => {
  it('reaches all that the job telling of promotions not shown needs', async () => {
    const app = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        EverywhereModule,
        CreatorModule,
      ],
    })
      .overrideModule(AnalyticsModule)
      .useModule(QuietAnalyticsModule)
      .overrideModule(NotificationsModule)
      .useModule(QuietNotificationsModule)
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(StripeService)
      .useValue({})
      .compile();

    expect(app.get(TellPromotionsNotShownUseCase)).toBeInstanceOf(
      TellPromotionsNotShownUseCase,
    );
  });
});
