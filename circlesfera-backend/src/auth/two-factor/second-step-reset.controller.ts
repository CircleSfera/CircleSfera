import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  type CurrentUserData,
} from '../decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import {
  ConfirmSecondStepResetDto,
  SecondStepResetLinkDto,
} from './dto/second-step-reset.dto.js';
import { SecondStepResetService } from './second-step-reset.service.js';

// How many times one address may try a link a minute: as many as the link of a
// new password.
export function linkTriesPerMinute(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return env.NODE_ENV !== 'production' ? 100 : 5;
}

/**
 * What the emails of a second step reset link to. The link is sent in the
 * body, never in the address, where logs would keep it, and nothing here says
 * whose it is. Opening it changes nothing: a mail reader opens links on its
 * own.
 */
@ApiTags('2FA')
@Controller('2fa/reset')
export class SecondStepResetController {
  constructor(private readonly resets: SecondStepResetService) {}

  @Post('link')
  @HttpCode(HttpStatus.OK)
  @Throttle({ short: { limit: linkTriesPerMinute(), ttl: 60_000 } })
  @ApiOperation({ summary: 'What the link of a second step reset is for' })
  @ApiResponse({ status: HttpStatus.OK })
  async link(@Body() dto: SecondStepResetLinkDto) {
    return this.resets.ofLink(dto.token);
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @Throttle({ short: { limit: linkTriesPerMinute(), ttl: 60_000 } })
  @ApiOperation({ summary: 'Confirm a second step reset with the password' })
  @ApiResponse({ status: HttpStatus.OK })
  async confirm(@Body() dto: ConfirmSecondStepResetDto) {
    return this.resets.confirm(dto.token, dto.password);
  }

  @Post('stop-by-link')
  @HttpCode(HttpStatus.OK)
  @Throttle({ short: { limit: linkTriesPerMinute(), ttl: 60_000 } })
  @ApiOperation({ summary: 'Stop a second step reset with its link' })
  @ApiResponse({ status: HttpStatus.OK })
  async stopByLink(@Body() dto: SecondStepResetLinkDto) {
    await this.resets.stopByLink(dto.token);
    return { stopped: true };
  }

  // From the settings. A session acting as a Profile the person works on as a
  // team member does not get here.
  @Post('stop')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Stop the second step reset of this sign-in' })
  @ApiResponse({ status: HttpStatus.OK })
  async stop(@CurrentUser() user: CurrentUserData) {
    await this.resets.stopFromSettings(user);
    return { stopped: true };
  }
}
