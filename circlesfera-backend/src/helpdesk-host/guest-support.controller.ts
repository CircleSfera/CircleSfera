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
import { HelpdeskDataPort } from '../helpdesk/helpdesk-data.port.js';
import { CreateGuestTicketDto } from './dto/create-guest-ticket.dto.js';

// The support form of whoever cannot sign in: no account yet, a forgotten
// address, locked out or suspended. No session: the bot check and the
// throttling stand in for it, and the Help Desk also limits each address.
// Like the notice of illegal content, the route is not outside the write
// protection (main.ts): the form first gets its token from /csrf-token,
// which needs no session either. Nothing the sender wrote, and not their
// address, is logged.
@Controller('support')
export class GuestSupportController {
  constructor(
    @Inject(HelpdeskDataPort) private readonly helpdesk: HelpdeskDataPort,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
  ) {}

  @Post('guest-tickets')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({
    short: { limit: 1, ttl: 5000 },
    medium: { limit: 5, ttl: 3_600_000 },
  })
  @ApiResponse({ status: HttpStatus.CREATED })
  async create(@Body() dto: CreateGuestTicketDto, @Req() req: Request) {
    const meta = requestAbuseMeta(
      req as unknown as Parameters<typeof requestAbuseMeta>[0],
    );
    await this.turnstile.assertValid(
      dto.captchaToken,
      meta.ip,
      meta.turnstileBypassToken,
    );
    return this.helpdesk.openGuestTicket({
      email: dto.email,
      subject: dto.subject,
      message: dto.message,
      category: dto.category,
      locale: dto.locale,
    });
  }
}
