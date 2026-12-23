import { HAND_REFUND_KINDS, type HandRefundKind } from '@circlesfera/shared';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseEnumPipe,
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
import { PaginationDto } from '../common/dto/pagination.dto.js';
import { AdminRefundsService } from './admin-refunds.service.js';
import { SettleRefundDto } from './dto/admin-refunds.dto.js';

const KINDS = Object.fromEntries(HAND_REFUND_KINDS.map((kind) => [kind, kind]));

// The refunds left to staff. They are never made from here: what staff did is
// written down.
@Controller('admin/refunds')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
@RequireStaffPermissions('payments')
export class AdminRefundsController {
  constructor(
    @Inject(AdminRefundsService)
    private readonly adminRefundsService: AdminRefundsService,
  ) {}

  @Get()
  @ApiResponse({ status: 200 })
  async getRefunds(@Query() query: PaginationDto) {
    return this.adminRefundsService.getRefunds(
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  @RequireAdminStepUp()
  @Post(':kind/:id/settle')
  @ApiResponse({ status: 201 })
  async settle(
    @Param('kind', new ParseEnumPipe(KINDS)) kind: HandRefundKind,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SettleRefundDto,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    return this.adminRefundsService.settle(admin.adminId, kind, id, dto);
  }
}
