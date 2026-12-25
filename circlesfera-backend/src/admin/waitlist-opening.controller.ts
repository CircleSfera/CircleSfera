import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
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
  RequireStaffPermissions,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { TellWaitlistDto } from './dto/tell-waitlist.dto.js';
import { WaitlistOpeningService } from './waitlist-opening.service.js';

// Writes to many people at once, so it asks for the same permission as the
// newsletter, not for that of editing the list.
@Controller('admin/waitlist/opening')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
export class WaitlistOpeningController {
  constructor(
    @Inject(WaitlistOpeningService)
    private readonly opening: WaitlistOpeningService,
  ) {}

  @Get()
  @RequireStaffPermissions('system')
  @ApiResponse({ status: HttpStatus.OK })
  state() {
    return this.opening.state();
  }

  @Post()
  @RequireStaffPermissions('system')
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: HttpStatus.OK })
  tellNext(
    @CurrentAdmin() admin: CurrentAdminData,
    @Body() dto: TellWaitlistDto,
  ) {
    return this.opening.tellNext(admin.adminId, dto.count);
  }
}
