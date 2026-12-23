import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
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
  RequireAdminStepUp,
  RequireStaffPermissions,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { AdminDisputesService } from './admin-disputes.service.js';
import { AdminDisputesQueryDto } from './dto/admin-disputes-query.dto.js';
import { SettleDisputeDto } from './dto/admin-refunds.dto.js';

@Controller('admin/disputes')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
@RequireStaffPermissions('payments')
export class AdminDisputesController {
  constructor(
    @Inject(AdminDisputesService)
    private readonly adminDisputesService: AdminDisputesService,
  ) {}

  @Get()
  @ApiResponse({ status: 200 })
  async getDisputes(@Query() query: AdminDisputesQueryDto) {
    return this.adminDisputesService.getDisputes(
      query.page ?? 1,
      query.limit ?? 20,
      query.state,
    );
  }

  @RequireAdminStepUp()
  @Post(':id/settle')
  @ApiResponse({ status: 201 })
  async settleDispute(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SettleDisputeDto,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    return this.adminDisputesService.settleDispute(admin.adminId, id, dto.note);
  }
}
