import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { requestAbuseMeta } from '../abuse/device-signal.service.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { tokenOfLink } from '../email/signed-id.js';
import { WaitlistLeave } from '../email/waitlist-leave.js';
import { InvitationDto } from './dto/invitation.dto.js';
import { JoinWaitlistDto } from './dto/join-waitlist.dto.js';
import { WaitlistService } from './waitlist.service.js';
import { WaitlistInviter } from './waitlist-inviter.service.js';

// Anyone can ask for the link that creates their account. The bot check
// and the throttling stand in for the session.
@Controller('waitlist')
export class WaitlistController {
  constructor(
    @Inject(WaitlistService) private readonly waitlist: WaitlistService,
    @Inject(WaitlistInviter) private readonly inviter: WaitlistInviter,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
    @Inject(WaitlistLeave) private readonly leaveTokens: WaitlistLeave,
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
    const person = await this.waitlist.join(dto.email, dto.locale);
    // Not waited for: one who has an account is not written to, and answering
    // sooner would tell so.
    if (person) void this.inviter.tellNow(person);
  }

  // The address of a personal link, for the sign-up page it opens. Only whoever
  // holds the link gets it. In the body, so that it is not in the logs.
  @Post('invitation')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { limit: 5, ttl: 1000 },
    medium: { limit: 30, ttl: 60_000 },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async invitation(@Body() dto: InvitationDto): Promise<{ email: string }> {
    const email = await this.waitlist.invitedEmail(dto.token);
    if (!email) throw new BadRequestException('Invalid link');
    return { email };
  }

  // Leaves the list from the link in one of its emails. A mail client posts
  // to it with no cookies or CSRF token, so it is excluded from CSRF: the
  // signed token is what authorises it, and it can only take its own address
  // off.
  @Post('leave')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({
    short: { limit: 5, ttl: 1000 },
    medium: { limit: 30, ttl: 60_000 },
  })
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  async leave(
    @Query('token') queryToken: unknown,
    @Body() body: unknown,
  ): Promise<void> {
    const emailHash = this.leaveTokens.verify(tokenOfLink(queryToken, body));
    if (!emailHash) throw new BadRequestException('Invalid link');
    await this.waitlist.leave(emailHash);
  }
}
