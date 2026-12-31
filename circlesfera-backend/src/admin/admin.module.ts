import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AdDeliveryModule } from '../ad-delivery/ad-delivery.module.js';
import { AdminAuthModule } from '../admin-auth/admin-auth.module.js';
import { AIModule } from '../ai/ai.module.js';
import { AudioModule } from '../audio/audio.module.js';
import { TwoFactorModule } from '../auth/two-factor/two-factor.module.js';
import {
  getRegisterQueueOptions,
  QUEUE_NAMES,
} from '../common/constants/queue-policy.constants.js';
import { CreatorModule } from '../creator/creator.module.js';
import { EmailModule } from '../email/email.module.js';
import { LiveRecordingModule } from '../live/recording/live-recording.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProfileStrikesModule } from '../strikes/profile-strikes.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import { TrustModule } from '../trust/trust.module.js';
import { UsersModule } from '../users/users.module.js';
import { WaitlistModule } from '../waitlist/waitlist.module.js';
import { AdminService } from './admin.service.js';
import { AdminAccountRecordService } from './admin-account-record.service.js';
import { AdminAccountStateService } from './admin-account-state.service.js';
import { AdminContentController } from './admin-content.controller.js';
import { AdminDisputesController } from './admin-disputes.controller.js';
import { AdminDisputesService } from './admin-disputes.service.js';
import { AdminLinkDomainsController } from './admin-link-domains.controller.js';
import { AdminLinkDomainsService } from './admin-link-domains.service.js';
import { AdminMediaController } from './admin-media.controller.js';
import { AdminNewslettersController } from './admin-newsletters.controller.js';
import { AdminNewslettersService } from './admin-newsletters.service.js';
import { AdminOperatorsController } from './admin-operators.controller.js';
import { AdminOperatorsService } from './admin-operators.service.js';
import { AdminOpsController } from './admin-ops.controller.js';
import { AdminOpsService } from './admin-ops.service.js';
import { AdminPlansController } from './admin-plans.controller.js';
import { AdminPlansService } from './admin-plans.service.js';
import { AdminProfileSuspensionController } from './admin-profile-suspension.controller.js';
import { AdminProfileSuspensionService } from './admin-profile-suspension.service.js';
import { AdminRefundsController } from './admin-refunds.controller.js';
import { AdminRefundsService } from './admin-refunds.service.js';
import { AdminRiskCasesController } from './admin-risk-cases.controller.js';
import { AdminRiskCasesService } from './admin-risk-cases.service.js';
import { AdminSanctionsService } from './admin-sanctions.service.js';
import { AdminSecondStepResetController } from './admin-second-step-reset.controller.js';
import { AdminStaffNotesService } from './admin-staff-notes.service.js';
import { AdminStatsController } from './admin-stats.controller.js';
import { AdminStatsService } from './admin-stats.service.js';
import { AdminSubscriptionsController } from './admin-subscriptions.controller.js';
import { AdminSubscriptionsService } from './admin-subscriptions.service.js';
import { AdminSystemController } from './admin-system.controller.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { AdminWaitlistService } from './admin-waitlist.service.js';
import { NewsletterSender } from './newsletter-sender.service.js';
import { RecurringIncomeService } from './recurring-income.service.js';
import { BulkDeleteContentUseCase } from './use-cases/content/commands/bulk-delete-content.use-case.js';
import { DeleteCommentUseCase } from './use-cases/content/commands/delete-comment.use-case.js';
import { DeletePostUseCase } from './use-cases/content/commands/delete-post.use-case.js';
import { DeleteStoryUseCase } from './use-cases/content/commands/delete-story.use-case.js';
import { EndLiveStreamUseCase } from './use-cases/content/commands/end-live-stream.use-case.js';
import { LogAdminActionUseCase } from './use-cases/content/commands/log-admin-action.use-case.js';
import { ModerateContentUseCase } from './use-cases/content/commands/moderate-content.use-case.js';
import { RemoveLiveUseCase } from './use-cases/content/commands/remove-live.use-case.js';
import { ReviewPromotionUseCase } from './use-cases/content/commands/review-promotion.use-case.js';
import { ReviewReportUseCase } from './use-cases/content/commands/review-report.use-case.js';
import { SetHashtagHiddenUseCase } from './use-cases/content/commands/set-hashtag-hidden.use-case.js';
import { WarnLiveHostUseCase } from './use-cases/content/commands/warn-live-host.use-case.js';
import { GetContentQuery } from './use-cases/content/queries/get-content.query.js';
import { GetLiveStreamsQuery } from './use-cases/content/queries/get-live-streams.query.js';
import { GetModerationQueueQuery } from './use-cases/content/queries/get-moderation-queue.query.js';
import { GetPostsQuery } from './use-cases/content/queries/get-posts.query.js';
import { GetPromotionsQuery } from './use-cases/content/queries/get-promotions.query.js';
import { GetReportsQuery } from './use-cases/content/queries/get-reports.query.js';
import { WaitlistOpeningController } from './waitlist-opening.controller.js';
import { WaitlistOpeningService } from './waitlist-opening.service.js';
import { WhoStaysService } from './who-stays.service.js';

@Module({
  imports: [
    PrismaModule,
    AdDeliveryModule,
    AdminAuthModule,
    AudioModule,
    AIModule,
    EmailModule,
    NotificationsModule,
    ProfileStrikesModule,
    TrustModule,
    TwoFactorModule,
    CreatorModule,
    UsersModule,
    PaymentsModule,
    StripeModule,
    LiveRecordingModule,
    WaitlistModule,
    BullModule.registerQueue(
      getRegisterQueueOptions(QUEUE_NAMES.AI_PROCESSING),
      getRegisterQueueOptions(QUEUE_NAMES.ANALYTICS_PROCESSING),
    ),
  ],
  controllers: [
    AdminProfileSuspensionController,
    AdminContentController,
    AdminLinkDomainsController,
    AdminMediaController,
    AdminNewslettersController,
    AdminOpsController,
    AdminPlansController,
    AdminDisputesController,
    AdminRefundsController,
    AdminSubscriptionsController,
    AdminOperatorsController,
    AdminStatsController,
    AdminSystemController,
    AdminUsersController,
    AdminRiskCasesController,
    AdminSecondStepResetController,
    WaitlistOpeningController,
  ],
  providers: [
    AdminProfileSuspensionService,
    AdminService,
    AdminLinkDomainsService,
    AdminNewslettersService,
    NewsletterSender,
    AdminOpsService,
    AdminPlansService,
    AdminDisputesService,
    AdminRefundsService,
    AdminSubscriptionsService,
    AdminOperatorsService,
    AdminUsersService,
    AdminAccountRecordService,
    AdminAccountStateService,
    AdminSanctionsService,
    AdminStaffNotesService,
    AdminWaitlistService,
    AdminRiskCasesService,
    AdminStatsService,
    RecurringIncomeService,
    WhoStaysService,
    WaitlistOpeningService,
    // Content Use Cases & Queries
    DeleteCommentUseCase,
    BulkDeleteContentUseCase,
    SetHashtagHiddenUseCase,
    DeletePostUseCase,
    DeleteStoryUseCase,
    EndLiveStreamUseCase,
    RemoveLiveUseCase,
    WarnLiveHostUseCase,
    LogAdminActionUseCase,
    ModerateContentUseCase,
    ReviewPromotionUseCase,
    ReviewReportUseCase,
    GetContentQuery,
    GetLiveStreamsQuery,
    GetModerationQueueQuery,
    GetPostsQuery,
    GetPromotionsQuery,
    GetReportsQuery,
  ],
})
export class AdminModule {}
