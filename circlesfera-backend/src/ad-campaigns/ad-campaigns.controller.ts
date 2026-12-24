import type {
  AdCampaignFigures,
  AdCampaignPage,
  AdCampaignView,
  AdCheckout,
  AdInvoiceLink,
  AdPostPage,
  AdSetView,
  AdsAccess,
  AdView,
} from '@circlesfera/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { AdFiguresService } from './ad-figures.service.js';
import { AdPaymentsService } from './ad-payments.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';
import { CreateAdDto, UpdateAdDto } from './dto/ad.dto.js';
import {
  CreateAdCampaignDto,
  UpdateAdCampaignDto,
} from './dto/ad-campaign.dto.js';
import {
  AdCampaignsQueryDto,
  AdPostsQueryDto,
} from './dto/ad-campaigns-query.dto.js';
import { CreateAdSetDto, UpdateAdSetDto } from './dto/ad-set.dto.js';
import { PayAdCampaignDto } from './dto/pay-ad-campaign.dto.js';
import { RaiseAdBudgetDto } from './dto/raise-ad-budget.dto.js';

// The Ads Manager of the Business Profile in use, by its owner only: no
// route here opens to a team member's session. No path says "ad" or "ads":
// the lists of ad blockers cut requests by those words, so an ad set is a
// "set" here and an ad a "creative".
@Controller('campaigns')
@UseGuards(JwtAuthGuard)
export class AdCampaignsController {
  constructor(
    private readonly access: AdsAccessService,
    private readonly campaigns: AdCampaignsService,
    private readonly adSets: AdSetsService,
    private readonly ads: AdsService,
    private readonly payments: AdPaymentsService,
    private readonly figures: AdFiguresService,
  ) {}

  // Whether the Ads Manager is open, and whether this Profile may use it.
  @Get('access')
  @ApiResponse({ status: 200 })
  status(@CurrentUser() user: CurrentUserData): Promise<AdsAccess> {
    return this.access.access(user);
  }

  @Get()
  @ApiResponse({ status: 200 })
  list(
    @CurrentUser() user: CurrentUserData,
    @Query() query: AdCampaignsQueryDto,
  ): Promise<AdCampaignPage> {
    return this.campaigns.list(user, query.cursor, query.limit);
  }

  @Post()
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  create(
    @CurrentUser() user: CurrentUserData,
    @Body() body: CreateAdCampaignDto,
  ): Promise<AdCampaignView> {
    return this.campaigns.create(user, body);
  }

  // What an ad may show, to choose from.
  @Get('posts')
  @ApiResponse({ status: 200 })
  posts(
    @CurrentUser() user: CurrentUserData,
    @Query() query: AdPostsQueryDto,
  ): Promise<AdPostPage> {
    return this.ads.posts(user, query.cursor);
  }

  @Get(':id')
  @ApiResponse({ status: 200 })
  get(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AdCampaignView> {
    return this.campaigns.get(user, id);
  }

  // What it got for its money: totals, never a person.
  @Get(':id/figures')
  @ApiResponse({ status: 200 })
  figuresOf(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AdCampaignFigures> {
    return this.figures.of(user, id);
  }

  @Patch(':id')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  update(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAdCampaignDto,
  ): Promise<AdCampaignView> {
    return this.campaigns.update(user, id, body);
  }

  @Delete(':id')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  remove(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.campaigns.remove(user, id);
  }

  // The page to pay the whole budget of a draft on, plus VAT. Asked again, it
  // gives another page and closes the one before.
  @Post(':id/payment')
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  pay(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PayAdCampaignDto,
  ): Promise<AdCheckout> {
    return this.payments.pay(user, id, body);
  }

  // The page to pay a larger budget of a paid campaign on, plus VAT. The
  // budget is as it was until it is paid.
  @Post(':id/budget')
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  raiseBudget(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RaiseAdBudgetDto,
  ): Promise<AdCheckout> {
    return this.payments.raiseBudget(user, id, body);
  }

  // Gives the open payment up, so the draft can change.
  @Delete(':id/payment')
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  giveUpPayment(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AdCampaignView> {
    return this.payments.giveUp(user, id);
  }

  // Ends a paid campaign for good: what it did not spend is given back.
  @Post(':id/cancellation')
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  cancel(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AdCampaignView> {
    return this.payments.cancel(user, id);
  }

  @Get(':id/payments/:paymentId/credit-note')
  @Throttle({ short: { limit: 20, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  creditNote(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ): Promise<AdInvoiceLink> {
    return this.payments.creditNote(user, id, paymentId);
  }

  @Get(':id/payments/:paymentId/invoice')
  @Throttle({ short: { limit: 20, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  invoice(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ): Promise<AdInvoiceLink> {
    return this.payments.invoice(user, id, paymentId);
  }

  // A campaign may be built in one go: its ad sets and ads are written one
  // after another, more often than campaigns are.
  @Post(':id/sets')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  createSet(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateAdSetDto,
  ): Promise<AdSetView> {
    return this.adSets.create(user, id, body);
  }

  @Patch('sets/:id')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  updateSet(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAdSetDto,
  ): Promise<AdSetView> {
    return this.adSets.update(user, id, body);
  }

  @Delete('sets/:id')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  removeSet(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.adSets.remove(user, id);
  }

  @Post('sets/:id/creatives')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  createCreative(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateAdDto,
  ): Promise<AdView> {
    return this.ads.create(user, id, body);
  }

  @Patch('creatives/:id')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  updateCreative(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAdDto,
  ): Promise<AdView> {
    return this.ads.update(user, id, body);
  }

  @Delete('creatives/:id')
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiResponse({ status: 200 })
  removeCreative(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ads.remove(user, id);
  }
}
