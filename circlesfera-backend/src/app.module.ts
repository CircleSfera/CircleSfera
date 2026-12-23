import * as dotenv from 'dotenv';

dotenv.config();

import { join } from 'node:path';
import { BullModule } from '@nestjs/bullmq';
import {
  ClassSerializerInterceptor,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ThrottlerModule } from '@nestjs/throttler';
import { SentryModule } from '@sentry/nestjs/setup';
import { LoggerModule } from 'nestjs-pino';
import { AbuseModule } from './abuse/abuse.module.js';
import { AdCampaignsModule } from './ad-campaigns/ad-campaigns.module.js';
import { AdInterestsModule } from './ad-interests/ad-interests.module.js';
import { AdminModule } from './admin/admin.module.js';
import { AdminAuthModule } from './admin-auth/admin-auth.module.js';
import { AdsConsentModule } from './ads-consent/ads-consent.module.js';
import { AIModule } from './ai/ai.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AppealsModule } from './appeals/appeals.module.js';
import { ArchiveModule } from './archive/archive.module.js';
import { AudioModule } from './audio/audio.module.js';
import { AccountStateModule } from './auth/account-state.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BookmarksModule } from './bookmarks/bookmarks.module.js';
import { BusinessStatsModule } from './business-stats/business-stats.module.js';
import { ChatModule } from './chat/chat.module.js';
import { CloseFriendsModule } from './close-friends/close-friends.module.js';
import { CollectionsModule } from './collections/collections.module.js';
import { CommentsModule } from './comments/comments.module.js';
import { RedisCacheModule } from './common/cache/cache.module.js';
import { validateEnv } from './common/config/env.validation.js';
import { APP_VALIDATION_OPTIONS } from './common/config/validation.config.js';
import { GLOBAL_DEFAULT_JOB_OPTIONS } from './common/constants/queue-policy.constants.js';
import { CorrelationMiddleware } from './common/correlation/correlation.middleware.js';
import { CsrfController } from './common/csrf/csrf.controller.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { RequestThrottlerGuard } from './common/guards/request-throttler.guard.js';
import { ObservabilityInterceptor } from './common/interceptors/observability.interceptor.js';
import { PlaceLanguageInterceptor } from './common/places/place-language.interceptor.js';
import {
  RedisModule,
  redisConnectionOptions,
} from './common/redis/redis.module.js';
import { CryptoModule } from './common/services/crypto.module.js';
import {
  createPinoRedactPaths,
  REDACTED_CENSOR,
} from './common/utils/redaction.util.js';
import { CompanyVerificationModule } from './company-verification/company-verification.module.js';
import { CreatorModule } from './creator/creator.module.js';
import { EditsModule } from './edits/edits.module.js';
import { EmailModule } from './email/email.module.js';
import { ExperimentsModule } from './experiments/experiments.module.js';
import { FavoritesModule } from './favorites/favorites.module.js';
import { FeedModule } from './feed/feed.module.js';
import { FollowsModule } from './follows/follows.module.js';
import { GifsModule } from './gifs/gifs.module.js';
import { HealthModule } from './health/health.module.js';
import { helpdeskFor } from './helpdesk/helpdesk.module.js';
import { CircleSferaHelpdeskHostModule } from './helpdesk-host/circlesfera-helpdesk-host.module.js';
import { HelpdeskIntegrationModule } from './helpdesk-integration/helpdesk-integration.module.js';
import { HiddenWordsModule } from './hidden-words/hidden-words.module.js';
import { HighlightsModule } from './highlights/highlights.module.js';
import { IllegalNoticesModule } from './illegal-notices/illegal-notices.module.js';
import { InteractiveModule } from './interactive/interactive.module.js';
import { LikesModule } from './likes/likes.module.js';
import { LiveModule } from './live/live.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { MediaModule } from './media/media.module.js';
import { NewsletterModule } from './newsletter/newsletter.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { OperationsModule } from './operations/operations.module.js';
import { OutboxModule } from './outbox/outbox.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PlacesModule } from './places/places.module.js';
import { PostsModule } from './posts/posts.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ProfilesModule } from './profiles/profiles.module.js';
import { PushModule } from './push/push.module.js';
import { RecentlyDeletedModule } from './recently-deleted/recently-deleted.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ReviewModule } from './review/review.module.js';
import { SearchModule } from './search/search.module.js';
import { SecurityReportsModule } from './security-reports/security-reports.module.js';
import { SeoModule } from './seo/seo.module.js';
import { SlackModule } from './slack/slack.module.js';
import { SocketModule } from './socket/socket.module.js';
import { StoriesModule } from './stories/stories.module.js';
import { ProfileStrikesModule } from './strikes/profile-strikes.module.js';
import { StudioTemplatesModule } from './studio-templates/studio-templates.module.js';
import { SystemSettingsModule } from './system-settings/system-settings.module.js';
import { TeamModule } from './team/team.module.js';
import { UploadsModule } from './uploads/uploads.module.js';
import { UsersModule } from './users/users.module.js';
import { WarehouseModule } from './warehouse/warehouse.module.js';
import { WebrtcModule } from './webrtc/webrtc.module.js';
import { WellKnownModule } from './well-known/well-known.module.js';
import { WhitelistModule } from './whitelist/whitelist.module.js';

@Module({
  imports: [
    SentryModule.forRoot(),
    LoggerModule.forRoot({
      pinoHttp: {
        transport:
          process.env.NODE_ENV !== 'production'
            ? {
                target: 'pino-pretty',
                options: {
                  colorize: true,
                  singleLine: true,
                  ignore: 'pid,hostname',
                },
              }
            : undefined,
        level: process.env.NODE_ENV !== 'production' ? 'debug' : 'info',
        redact: {
          paths: createPinoRedactPaths(),
          censor: REDACTED_CENSOR,
        },
      },
    }),

    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    RedisModule,
    RedisCacheModule,
    CryptoModule,
    SystemSettingsModule,
    AbuseModule,
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: redisConnectionOptions(configService),
        defaultJobOptions: GLOBAL_DEFAULT_JOB_OPTIONS,
      }),
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ObservabilityModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            name: 'short',
            ttl: 1000, // 1 second
            limit: config.get<number>('THROTTLE_SHORT_LIMIT') || 100,
          },
          {
            name: 'medium',
            ttl: 60000, // 1 minute
            limit: config.get<number>('THROTTLE_MEDIUM_LIMIT') || 1000,
          },
          {
            name: 'long',
            ttl: 3600000, // 1 hour
            limit: config.get<number>('THROTTLE_LONG_LIMIT') || 5000,
          },
        ],
      }),
    }),
    PrismaModule,
    AccountStateModule,
    AuthModule,
    AdminAuthModule,
    ProfilesModule,
    PostsModule,
    RecentlyDeletedModule,
    ArchiveModule,
    CommentsModule,
    LikesModule,
    FollowsModule,
    StoriesModule,
    NotificationsModule,
    ChatModule,
    GifsModule,
    SearchModule,
    UploadsModule,
    BookmarksModule,
    CollectionsModule,
    MediaModule,
    ...(process.env.CLOUDINARY_NAME
      ? []
      : [
          ServeStaticModule.forRoot({
            rootPath: join(process.cwd(), 'uploads'),
            serveRoot: '/uploads',
          }),
        ]),
    HighlightsModule,
    InteractiveModule,
    CloseFriendsModule,
    FavoritesModule,
    ReportsModule,
    UsersModule,
    AdInterestsModule,
    AdCampaignsModule,
    AppealsModule,
    ProfileStrikesModule,
    SocketModule,
    AIModule,
    AudioModule,
    EmailModule,
    AdminModule,
    CreatorModule,
    WhitelistModule,
    AnalyticsModule,
    HealthModule,
    PaymentsModule,
    PlacesModule,
    PushModule,
    SeoModule,
    FeedModule,
    HiddenWordsModule,
    WebrtcModule,
    EditsModule,
    StudioTemplatesModule,
    SlackModule,
    helpdeskFor(CircleSferaHelpdeskHostModule),
    HelpdeskIntegrationModule,
    ExperimentsModule,
    AdsConsentModule,
    MaintenanceModule,
    LiveModule,
    WarehouseModule,
    OutboxModule,
    SecurityReportsModule,
    OperationsModule,
    NewsletterModule,
    IllegalNoticesModule,
    ReviewModule,
    WellKnownModule,
    TeamModule,
    CompanyVerificationModule,
    BusinessStatsModule,
  ],
  controllers: [AppController, CsrfController],
  providers: [
    AppService,
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe(APP_VALIDATION_OPTIONS),
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ObservabilityInterceptor,
    },
    // Runs on the response after it is serialized, so it sees plain data.
    {
      provide: APP_INTERCEPTOR,
      useClass: PlaceLanguageInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ClassSerializerInterceptor,
    },
    {
      provide: APP_GUARD,
      useClass: RequestThrottlerGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}
