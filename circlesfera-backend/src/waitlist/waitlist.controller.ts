import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { requestAbuseMeta } from '../abuse/device-signal.service.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { JoinWaitlistDto } from './dto/join-waitlist.dto.js';
import { WaitlistService } from './waitlist.service.js';

// Anyone can ask to be told when they can create an account. The bot check
// and the throttling stand in for the session.
@Controller('waitlist')
export class WaitlistController {
  constructor(
    @Inject(WaitlistService) private readonly waitlist: WaitlistService,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
  ) {}

  // The answer is the same for an email that was already on the list: it
  // never tells who is on it.
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({
    short: { limit: 5, ttl: 1000 },
    medium: { limit: 30, ttl: 60_000 },
  })
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  async join(@Body() dto: JoinWaitlistDto, @Req() req: Request): Promise<void> {
    const meta = requestAbuseMeta(
      req as unknown as Parameters<typeof requestAbuseMeta>[0],
    );
    await this.turnstile.assertValid(
      dto.captchaToken,
      meta.ip,
      meta.turnstileBypassToken,
    );
    await this.waitlist.join(dto.email, dto.locale);
  }
}
