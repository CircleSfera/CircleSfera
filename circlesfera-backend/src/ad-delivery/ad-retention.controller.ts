import type { AdRetention } from '@circlesfera/shared';
import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  AdminGuard,
  RequireStaffPermissions,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { AdRetentionService } from './ad-retention.service.js';

// What staff read of the test on whether ads make people leave: totals only.
// Its path says no "ad": the lists of ad blockers cut requests by that word.
@Controller('admin/experiments/retention')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
@RequireStaffPermissions('experiments')
export class AdRetentionController {
  constructor(
    @Inject(AdRetentionService) private readonly retention: AdRetentionService,
  ) {}

  @Get()
  @ApiResponse({ status: 200 })
  results(): Promise<AdRetention> {
    return this.retention.results();
  }
}
