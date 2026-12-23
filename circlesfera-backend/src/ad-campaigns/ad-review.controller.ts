import type { AdReviewItem } from '@circlesfera/shared';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  CurrentAdmin,
  type CurrentAdminData,
} from '../auth/decorators/current-admin.decorator.js';
import {
  AdminGuard,
  RequireStaffPermissions,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import type { PaginatedResult } from '../common/dto/pagination.dto.js';
import { AdReviewService } from './ad-review.service.js';
import { AdReviewQueryDto, DecideAdDto } from './dto/ad-review.dto.js';

// The Backoffice queue of ads. Named "creatives", as in the Ads Manager: the
// lists of ad blockers cut requests that say "ads".
@Controller('admin/creatives')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
@RequireStaffPermissions('content')
export class AdReviewController {
  constructor(
    @Inject(AdReviewService) private readonly review: AdReviewService,
  ) {}

  @Get()
  @ApiResponse({ status: 200 })
  list(
    @Query() query: AdReviewQueryDto,
  ): Promise<PaginatedResult<AdReviewItem>> {
    return this.review.list(query.status, query.page, query.limit);
  }

  @Patch(':id')
  @ApiResponse({ status: 200 })
  decide(
    @CurrentAdmin() admin: CurrentAdminData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideAdDto,
  ): Promise<AdReviewItem> {
    return this.review.decide(admin.adminId, id, body);
  }
}
