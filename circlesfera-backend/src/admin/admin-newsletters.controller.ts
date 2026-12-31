import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
  RequireStaffPermissions,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { AdminNewslettersService } from './admin-newsletters.service.js';
import { AdminQueryDto } from './dto/admin-query.dto.js';
import {
  BroadcastAudienceDto,
  BroadcastEmailDto,
  StartBroadcastDto,
} from './dto/broadcast-email.dto.js';

@Controller('admin/broadcast')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
export class AdminNewslettersController {
  constructor(
    @Inject(AdminNewslettersService)
    private readonly newsletters: AdminNewslettersService,
  ) {}

  @Post()
  @RequireStaffPermissions('system')
  @ApiResponse({ status: HttpStatus.CREATED })
  start(
    @Body() dto: StartBroadcastDto,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    return this.newsletters.start(admin.adminId, dto);
  }

  @Post(':id/stop')
  @RequireStaffPermissions('system')
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: HttpStatus.OK })
  stop(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    return this.newsletters.stop(admin.adminId, id);
  }

  @Get('recipients')
  @RequireStaffPermissions('system')
  @ApiResponse({ status: HttpStatus.OK })
  countRecipients(@Query() audience: BroadcastAudienceDto) {
    return this.newsletters.countRecipients(audience);
  }

  @Post('test')
  @RequireStaffPermissions('system')
  @ApiResponse({ status: HttpStatus.CREATED })
  sendTest(
    @Body() dto: BroadcastEmailDto,
    @CurrentAdmin() admin: CurrentAdminData,
  ) {
    return this.newsletters.sendTest(admin.adminId, dto);
  }

  @Get('history')
  @RequireStaffPermissions('system')
  @ApiResponse({ status: HttpStatus.OK })
  list(@Query() query: AdminQueryDto) {
    return this.newsletters.list(query.page ?? 1, query.limit ?? 10);
  }
}
