import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { type CurrentUserData } from '../auth/decorators/current-user.decorator.js';
import { CreatorAccountGuard } from '../auth/guards/creator-account.guard.js';
import { ElitePlanGuard } from '../auth/guards/elite-plan.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { MemberAllowed } from '../team/member-allowed.decorator.js';
import {
  CreatePromotionDto,
  UpdatePromotionDto,
} from './dto/create-promotion.dto.js';
// Promotions
import { EstimatePromotionReachDto } from './dto/estimate-promotion-reach.dto.js';
// Analytics
import { ExportAnalyticsCsvUseCase } from './use-cases/analytics/commands/export-analytics-csv.use-case.js';
import { GetAudienceRetentionQuery } from './use-cases/analytics/queries/get-audience-retention.query.js';
import { GetCreatorStatsQuery } from './use-cases/analytics/queries/get-creator-stats.query.js';
import { GetTopContentQuery } from './use-cases/analytics/queries/get-top-content.query.js';
// Content
import { GetCreatorPostsQuery } from './use-cases/content/queries/get-creator-posts.query.js';
import { GetCreatorStoriesQuery } from './use-cases/content/queries/get-creator-stories.query.js';
import { CreatePromotionUseCase } from './use-cases/promotions/commands/create-promotion.use-case.js';
import { ManagePromotionUseCase } from './use-cases/promotions/commands/manage-promotion.use-case.js';
import { RecordPromotionInteractionUseCase } from './use-cases/promotions/commands/record-promotion-interaction.use-case.js';
import { ownPromotion } from './use-cases/promotions/own-promotion.js';
import { EstimatePromotionReachQuery } from './use-cases/promotions/queries/estimate-promotion-reach.query.js';
import { GetPromotionsQuery } from './use-cases/promotions/queries/get-promotions.query.js';

interface AuthRequest extends Request {
  user: CurrentUserData;
}

@Controller('creator')
@UseGuards(JwtAuthGuard)
export class CreatorController {
  constructor(
    @Inject(AnalyticsService)
    private readonly analyticsService: AnalyticsService,
    // Analytics
    @Inject(GetCreatorStatsQuery)
    private readonly getCreatorStatsQ: GetCreatorStatsQuery,
    @Inject(GetAudienceRetentionQuery)
    private readonly getAudienceRetentionQ: GetAudienceRetentionQuery,
    @Inject(GetTopContentQuery)
    private readonly getTopContentQ: GetTopContentQuery,
    @Inject(ExportAnalyticsCsvUseCase)
    private readonly exportAnalyticsCsvUC: ExportAnalyticsCsvUseCase,
    // Content
    @Inject(GetCreatorPostsQuery)
    private readonly getCreatorPostsQ: GetCreatorPostsQuery,
    @Inject(GetCreatorStoriesQuery)
    private readonly getCreatorStoriesQ: GetCreatorStoriesQuery,
    // Promotions
    @Inject(GetPromotionsQuery)
    private readonly getPromotionsQ: GetPromotionsQuery,
    @Inject(EstimatePromotionReachQuery)
    private readonly estimatePromotionReachQ: EstimatePromotionReachQuery,
    @Inject(CreatePromotionUseCase)
    private readonly createPromotionUC: CreatePromotionUseCase,
    @Inject(ManagePromotionUseCase)
    private readonly managePromotionUC: ManagePromotionUseCase,
    @Inject(RecordPromotionInteractionUseCase)
    private readonly recordPromotionInteractionUC: RecordPromotionInteractionUseCase,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
  ) {}

  @Get('stats')
  @MemberAllowed('analytics.read')
  @UseGuards(CreatorAccountGuard)
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: HttpStatus.OK })
  async getStats(@Req() req: AuthRequest) {
    return this.getCreatorStatsQ.execute(req.user.profileId);
  }

  @Get('activity-chart')
  @MemberAllowed('analytics.read')
  @UseGuards(CreatorAccountGuard)
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: HttpStatus.OK })
  async getActivityChart(@Req() req: AuthRequest) {
    const dashboard = await this.analyticsService.getCreatorDashboard(
      req.user.profileId,
      14,
    );
    return dashboard.charts.dailyMetrics;
  }

  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'type', required: false })
  @Get('posts')
  @MemberAllowed('analytics.read')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200 })
  async getPosts(
    @Req() req: AuthRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('type') type?: string,
  ) {
    return this.getCreatorPostsQ.execute(
      req.user.profileId,
      page ? Number.parseInt(page, 10) : 1,
      limit ? Number.parseInt(limit, 10) : 10,
      type,
    );
  }

  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @Get('stories')
  @MemberAllowed('analytics.read')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200 })
  async getStories(
    @Req() req: AuthRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.getCreatorStoriesQ.execute(
      req.user.profileId,
      page ? Number.parseInt(page, 10) : 1,
      limit ? Number.parseInt(limit, 10) : 10,
    );
  }

  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @Get('promotions')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200 })
  async getPromotions(
    @Req() req: AuthRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.getPromotionsQ.execute(
      req.user.userId,
      page ? Number.parseInt(page, 10) : 1,
      limit ? Number.parseInt(limit, 10) : 10,
    );
  }

  // Before a promotion is bought: a range of the people it can be shown to
  // in the countries and languages chosen, the exact most times its budget can show it, and
  // whether the post or the story can be promoted at all.
  @Get('promotions/audience')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200 })
  async estimatePromotionReach(
    @Req() req: AuthRequest,
    @Query() query: EstimatePromotionReachDto,
  ) {
    return this.estimatePromotionReachQ.execute(
      query.dailyBudget,
      query.durationDays,
      query.countries,
      query.languages,
      {
        postId: query.postId,
        storyId: query.storyId,
        userId: req.user.userId,
      },
    );
  }

  // Whether promotions are on sale, so the app offers to buy one only then.
  @Get('promotions/on-sale')
  @ApiResponse({ status: 200 })
  async promotionsOnSale(): Promise<{ onSale: boolean }> {
    return {
      onSale: await this.systemSettings.isEnabled(
        SYSTEM_SETTING_KEYS.PROMOTIONS_ON_SALE,
      ),
    };
  }

  // How one the person bought stands, once they come back from paying.
  @Get('promotions/:id/state')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200 })
  async promotionState(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.getPromotionsQ.state(req.user.userId, id);
  }

  @Post('promotions')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 201, type: Object })
  async createPromotion(
    @Req() req: AuthRequest,
    @Body() body: CreatePromotionDto,
  ) {
    return this.createPromotionUC.execute(
      req.user.userId,
      body.targetType,
      body.targetId,
      body.durationDays,
      body.dailyBudget,
      body.currency,
      body.countries,
      body.languages,
    ) as Promise<unknown>;
  }

  @Post('promotions/:id/view')
  @ApiResponse({ status: 201 })
  async recordPromotionView(@Req() req: AuthRequest, @Param('id') id: string) {
    const { userId, profileId } = req.user;
    return this.recordPromotionInteractionUC.recordView(id, {
      userId,
      profileId,
    });
  }

  @Delete('promotions/:id')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200, type: Object })
  async cancelPromotion(@Req() req: AuthRequest, @Param('id') id: string) {
    return ownPromotion(
      await this.managePromotionUC.cancelPromotion(req.user.userId, id),
    );
  }

  @Post('promotions/:id/pause')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 201, type: Object })
  async pausePromotion(@Req() req: AuthRequest, @Param('id') id: string) {
    return ownPromotion(
      await this.managePromotionUC.pausePromotion(req.user.userId, id),
    );
  }

  @Post('promotions/:id/resume')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 201, type: Object })
  async resumePromotion(@Req() req: AuthRequest, @Param('id') id: string) {
    return ownPromotion(
      await this.managePromotionUC.resumePromotion(req.user.userId, id),
    );
  }

  @Post('promotions/:id/click')
  @ApiResponse({ status: 201 })
  async recordPromotionClick(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.recordPromotionInteractionUC.recordClick(id, req.user.userId);
  }

  @Patch('promotions/:id')
  @UseGuards(CreatorAccountGuard)
  @ApiResponse({ status: 200, type: Object })
  async updatePromotion(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: UpdatePromotionDto,
  ) {
    return ownPromotion(
      await this.managePromotionUC.updatePromotion(req.user.userId, id, body),
    );
  }

  // Advanced analytics come with the Creator and Business plans. The
  // summary, the content lists and promotions stay with the kind of account
  // alone.
  @Get('analytics/retention')
  @MemberAllowed('analytics.read')
  @UseGuards(CreatorAccountGuard, ElitePlanGuard)
  @ApiResponse({ status: 200 })
  async getAudienceRetentionAnalytics(@Req() req: AuthRequest) {
    return this.getAudienceRetentionQ.execute(req.user.profileId);
  }

  @ApiQuery({ name: 'limit', required: false })
  @Get('analytics/top-posts')
  @MemberAllowed('analytics.read')
  @UseGuards(CreatorAccountGuard, ElitePlanGuard)
  @ApiResponse({ status: 200 })
  async getTopPerformingContent(
    @Req() req: AuthRequest,
    @Query('limit') limit?: string,
  ) {
    return this.getTopContentQ.execute(
      req.user.profileId,
      limit ? Number.parseInt(limit, 10) : 5,
    );
  }

  @ApiQuery({ name: 'period', required: false })
  @Get('analytics/export')
  @UseGuards(CreatorAccountGuard, ElitePlanGuard)
  @Header('Content-Type', 'text/csv')
  @Header(
    'Content-Disposition',
    'attachment; filename="circlesfera-analytics-report.csv"',
  )
  @ApiResponse({ status: 200, type: String })
  async exportAnalyticsCsv(
    @Req() req: AuthRequest,
    @Query('period') period?: string,
  ) {
    return this.exportAnalyticsCsvUC.execute(
      req.user.profileId,
      period || '30d',
    );
  }
}
