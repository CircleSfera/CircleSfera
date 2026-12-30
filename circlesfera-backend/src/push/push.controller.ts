import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { CurrentUserData } from '../auth/decorators/current-user.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { SubscribePushDto } from './dto/subscribe.dto.js';
import { SubscribeNativeDto } from './dto/subscribe-native.dto.js';
import { PushService } from './push.service.js';

@Controller('push')
export class PushController {
  constructor(
    @Inject(PushService) private readonly pushService: PushService,
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  @Get('public-key')
  @ApiResponse({ status: 200 })
  getPublicKey() {
    return { publicKey: this.configService.get<string>('VAPID_PUBLIC_KEY') };
  }

  @Post('subscribe')
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiResponse({ status: 201 })
  async subscribe(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: SubscribePushDto,
  ) {
    return this.pushService.subscribe(user.userId, dto);
  }

  @Delete('unsubscribe')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200, type: Object })
  async unsubscribe(
    @CurrentUser() user: CurrentUserData,
    @Query('endpoint') endpoint: string,
  ) {
    return this.pushService.unsubscribe(user.userId, endpoint);
  }

  @Post('subscribe-native')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 201 })
  async subscribeNative(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: SubscribeNativeDto,
  ) {
    await this.pushService.subscribeNative(user.userId, dto);
    return { success: true };
  }

  @Delete('unsubscribe-native')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async unsubscribeNative(
    @CurrentUser() user: CurrentUserData,
    @Query('token') token: string,
  ) {
    if (!token) return { success: true };
    await this.pushService.unsubscribeNative(user.userId, token);
    return { success: true };
  }
}
