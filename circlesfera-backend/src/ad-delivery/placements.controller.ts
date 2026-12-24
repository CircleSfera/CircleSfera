import {
  Controller,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AdDeliveryService } from './ad-delivery.service.js';

// What the app tells of the ads it shows. No path says "ad": the lists of ad
// blockers cut requests by that word.
@Controller('placements')
@UseGuards(JwtAuthGuard)
export class PlacementsController {
  constructor(
    @Inject(AdDeliveryService) private readonly delivery: AdDeliveryService,
  ) {}

  @Post(':id/seen')
  @ApiResponse({ status: 201 })
  seen(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ success: boolean }> {
    return this.delivery.recordView(id, user.userId);
  }

  @Post(':id/opened')
  @ApiResponse({ status: 201 })
  opened(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ success: boolean }> {
    return this.delivery.recordClick(id, user.userId);
  }
}
