import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import { CreatorController } from './creator.controller.js';

// Analytics
import { ExportAnalyticsCsvUseCase } from './use-cases/analytics/commands/export-analytics-csv.use-case.js';
import { GetAudienceRetentionQuery } from './use-cases/analytics/queries/get-audience-retention.query.js';
import { GetCreatorStatsQuery } from './use-cases/analytics/queries/get-creator-stats.query.js';
import { GetTopContentQuery } from './use-cases/analytics/queries/get-top-content.query.js';

// Content
import { GetCreatorPostsQuery } from './use-cases/content/queries/get-creator-posts.query.js';
import { GetCreatorStoriesQuery } from './use-cases/content/queries/get-creator-stories.query.js';

// Promotions
import { CreatePromotionUseCase } from './use-cases/promotions/commands/create-promotion.use-case.js';
import { ManagePromotionUseCase } from './use-cases/promotions/commands/manage-promotion.use-case.js';
import { RecordPromotionInteractionUseCase } from './use-cases/promotions/commands/record-promotion-interaction.use-case.js';
import { RefundPromotionUseCase } from './use-cases/promotions/commands/refund-promotion.use-case.js';
import { TellPromotionsNotShownUseCase } from './use-cases/promotions/commands/tell-promotions-not-shown.use-case.js';
import { EstimatePromotionReachQuery } from './use-cases/promotions/queries/estimate-promotion-reach.query.js';
import { GetPromotionsQuery } from './use-cases/promotions/queries/get-promotions.query.js';

@Module({
  imports: [PrismaModule, AnalyticsModule, StripeModule, NotificationsModule],
  controllers: [CreatorController],
  providers: [
    // Analytics
    GetCreatorStatsQuery,
    GetAudienceRetentionQuery,
    GetTopContentQuery,
    ExportAnalyticsCsvUseCase,
    // Content
    GetCreatorPostsQuery,
    GetCreatorStoriesQuery,
    // Promotions
    GetPromotionsQuery,
    EstimatePromotionReachQuery,
    CreatePromotionUseCase,
    ManagePromotionUseCase,
    RecordPromotionInteractionUseCase,
    RefundPromotionUseCase,
    TellPromotionsNotShownUseCase,
  ],
  exports: [RefundPromotionUseCase],
})
export class CreatorModule {}
