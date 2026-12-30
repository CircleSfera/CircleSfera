import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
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
import { SecondStepResetService } from '../auth/two-factor/second-step-reset.service.js';
import { StartSecondStepResetDto } from './dto/start-second-step-reset.dto.js';

// The way back for whoever lost the second step of a sign-in. Staff start it
// and may stop it; it goes off only once its person confirms it, and later.
@Controller('admin/users/:id')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
export class AdminSecondStepResetController {
  constructor(
    @Inject(SecondStepResetService)
    private readonly resets: SecondStepResetService,
  ) {}

  @Get('sign-ins')
  @RequireStaffPermissions('users.read')
  @ApiResponse({ status: 200 })
  async getSignIns(@Param('id', ParseUUIDPipe) id: string) {
    return this.resets.ofAccount(id);
  }

  @Post('sign-ins/:signInId/second-step-reset')
  @RequireStaffPermissions('users.write')
  @RequireAdminStepUp()
  @ApiResponse({ status: 201 })
  async start(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('signInId', ParseUUIDPipe) signInId: string,
    @Body() dto: StartSecondStepResetDto,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    await this.resets.start(admin.adminId, id, signInId, dto);
    return { started: true };
  }

  // No fresh authenticator check: stopping one takes nothing from anybody.
  @Post('second-step-resets/:resetId/stop')
  @RequireStaffPermissions('users.write')
  @ApiResponse({ status: 201 })
  async stop(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('resetId', ParseUUIDPipe) resetId: string,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    await this.resets.stopByStaff(admin.adminId, id, resetId);
    return { stopped: true };
  }
}
