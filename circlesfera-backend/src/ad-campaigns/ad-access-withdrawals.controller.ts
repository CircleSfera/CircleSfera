import type { AdAccessWithdrawalItem } from '@circlesfera/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import {
  type PaginatedResult,
  PaginationDto,
} from '../common/dto/pagination.dto.js';
import { AdAccessWithdrawalsService } from './ad-access-withdrawals.service.js';
import { WithdrawAdAccessDto } from './dto/ad-access.dto.js';

// Who has no access to advertising because staff withdrew it. Named as the
// queue of ads is.
@Controller('admin/creatives/withdrawals')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
@RequireStaffPermissions('content')
export class AdAccessWithdrawalsController {
  constructor(
    @Inject(AdAccessWithdrawalsService)
    private readonly withdrawals: AdAccessWithdrawalsService,
  ) {}

  @Get()
  @ApiResponse({ status: 200 })
  list(
    @Query() { page = 1, limit = 20 }: PaginationDto,
  ): Promise<PaginatedResult<AdAccessWithdrawalItem>> {
    return this.withdrawals.list(page, limit);
  }

  @Post()
  @HttpCode(204)
  @ApiResponse({ status: 204 })
  withdraw(
    @CurrentAdmin() admin: CurrentAdminData,
    @Body() body: WithdrawAdAccessDto,
  ): Promise<void> {
    return this.withdrawals.withdraw(admin.adminId, body);
  }

  @Patch(':id/restore')
  @HttpCode(204)
  @ApiResponse({ status: 204 })
  restore(
    @CurrentAdmin() admin: CurrentAdminData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.withdrawals.restore(admin.adminId, id);
  }
}
