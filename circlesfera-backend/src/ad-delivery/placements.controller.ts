import type { HiddenAdvertiser } from '@circlesfera/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AdDeliveryService } from './ad-delivery.service.js';
import { ShownInDto } from './dto/shown-in.dto.js';
import { HiddenAdvertisersService } from './hidden-advertisers.service.js';

// What the app tells of the ads it shows, and the advertisers the person of
// the session does not want to see, for all their Profiles. No path says "ad": the lists of ad
// blockers cut requests by that word.
@Controller('placements')
@UseGuards(JwtAuthGuard)
export class PlacementsController {
  constructor(
    @Inject(AdDeliveryService) private readonly delivery: AdDeliveryService,
    @Inject(HiddenAdvertisersService)
    private readonly hiddenAdvertisers: HiddenAdvertisersService,
  ) {}

  @Get('hidden')
  @ApiResponse({ status: 200 })
  hidden(@CurrentUser() user: CurrentUserData): Promise<HiddenAdvertiser[]> {
    return this.hiddenAdvertisers.list(user.userId);
  }

  @Put('hidden/:profileId')
  @ApiResponse({ status: 200 })
  hide(
    @CurrentUser() user: CurrentUserData,
    @Param('profileId', ParseUUIDPipe) profileId: string,
  ): Promise<{ success: true }> {
    return this.hiddenAdvertisers.hide(user.userId, profileId);
  }

  @Delete('hidden/:profileId')
  @ApiResponse({ status: 200 })
  showAgain(
    @CurrentUser() user: CurrentUserData,
    @Param('profileId', ParseUUIDPipe) profileId: string,
  ): Promise<{ success: true }> {
    return this.hiddenAdvertisers.show(user.userId, profileId);
  }

  @Post(':id/seen')
  @ApiResponse({ status: 201 })
  seen(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() { placement }: ShownInDto,
  ): Promise<{ success: boolean }> {
    return this.delivery.recordView(id, user.userId, placement);
  }

  @Post(':id/opened')
  @ApiResponse({ status: 201 })
  opened(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() { placement }: ShownInDto,
  ): Promise<{ success: boolean }> {
    return this.delivery.recordClick(id, user.userId, placement);
  }
}
