import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { requestAbuseMeta } from '../../abuse/device-signal.service.js';
import {
  ACCESS_TOKEN_COOKIE,
  accessTokenCookieOptions,
  REFRESH_TOKEN_COOKIE,
  refreshTokenCookieOptions,
} from '../../common/config/cookie.config.js';
import { AuthService } from '../auth.service.js';
import {
  CurrentUser,
  type CurrentUserData,
} from '../decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import {
  AuthenticatePasskeyDto,
  DeletePasskeyDto,
  GetPasskeyOptionsDto,
  RegisterPasskeyDto,
} from './dto/passkey.dto.js';
import { PasskeyService, passkeySignInRefused } from './passkey.service.js';

/**
 * How many passkey sign-in calls one IP may make a minute, to login-options
 * and to login-verify each. Every login-options call keeps a challenge in
 * Redis for five minutes, for nobody as for an account, and production
 * Redis never evicts (it holds the BullMQ queues): the limit bounds what one
 * client can keep there, about 100 keys of some 150 bytes at 20 a minute.
 * A sign-in takes one call to each; 20 leaves room for retries and for
 * people behind one address, as password sign-in allows 30. Outside
 * production, 100, so the tests can run; THROTTLE_AUTH_LIMIT overrides
 * both, as it does for password sign-in (load tests).
 *
 * It takes the place of the API's `short` window (100 a second) on these two
 * routes, as password sign-in's does: there the count is per minute, not
 * per second, and not in addition to it. The `medium` (1000 a minute) and
 * `long` (5000 an hour) windows still apply.
 */
export function passkeySignInPerMinute(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return (
    Number(env.THROTTLE_AUTH_LIMIT) ||
    (env.NODE_ENV !== 'production' ? 100 : 20)
  );
}
const PASSKEY_SIGN_IN_THROTTLE = {
  short: { limit: passkeySignInPerMinute(), ttl: 60_000 },
};

// REST controller for FIDO2/WebAuthn passkey registration and authentication.
@Controller('auth/passkey')
export class PasskeyController {
  constructor(
    private readonly passkeyService: PasskeyService,
    private readonly authService: AuthService,
  ) {}

  // List all registered passkeys for the current user.
  @UseGuards(JwtAuthGuard)
  @Get()
  @ApiResponse({ status: 200 })
  async listPasskeys(@CurrentUser() user: CurrentUserData) {
    return this.passkeyService.getUserPasskeys(user.userId, user.signInId);
  }

  // Generate WebAuthn registration options (requires auth).
  @UseGuards(JwtAuthGuard)
  @Post('register-options')
  @ApiResponse({ status: 201, type: Object })
  async generateRegistrationOptions(@CurrentUser() user: CurrentUserData) {
    return this.passkeyService.generateRegistrationOptions(
      user.userId,
      undefined,
      user.signInId,
    );
  }

  // Verify WebAuthn registration and store the passkey (requires auth).
  @UseGuards(JwtAuthGuard)
  @Post('register-verify')
  @ApiResponse({ status: 201, type: Object })
  async verifyRegistration(
    @CurrentUser() user: CurrentUserData,
    @Body() body: RegisterPasskeyDto,
  ) {
    return this.passkeyService.verifyRegistration(
      user.userId,
      body.registrationResponse,
      user.signInId,
    );
  }

  // Generate WebAuthn authentication options for passwordless login.
  @Post('login-options')
  @Throttle(PASSKEY_SIGN_IN_THROTTLE)
  @ApiResponse({ status: 201, type: Object })
  async generateAuthenticationOptions(@Body() dto: GetPasskeyOptionsDto) {
    if (dto.sensitivity) {
      return this.passkeyService.generateAuthenticationOptions(
        dto.email,
        dto.sensitivity,
      );
    }
    return this.passkeyService.generateAuthenticationOptions(dto.email);
  }

  // Verify WebAuthn authentication response and issue JWT tokens as HTTP-only cookies.
  @Post('login-verify')
  @Throttle(PASSKEY_SIGN_IN_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: HttpStatus.OK })
  async verifyAuthentication(
    @Req() req: Request,
    @Body() body: AuthenticatePasskeyDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ message: string }> {
    const result = await this.passkeyService.verifyAuthentication(
      body.email,
      body.authenticationResponse,
    );

    if (result.verified && result.userId) {
      const tokens = await this.authService.loginById(
        result.userId,
        this.abuseMeta(req),
        result.signInId,
      );
      res.cookie(
        ACCESS_TOKEN_COOKIE,
        tokens.accessToken,
        accessTokenCookieOptions,
      );
      res.cookie(
        REFRESH_TOKEN_COOKIE,
        tokens.refreshToken,
        refreshTokenCookieOptions,
      );
      return { message: 'Passkey login successful' };
    }

    // The same answer as every other refusal of a passkey sign-in.
    throw passkeySignInRefused();
  }

  // Sensitive authentication options for the signed-in user (step-up before
  // removing a passkey).
  @UseGuards(JwtAuthGuard)
  @Post('step-up-options')
  @ApiResponse({ status: 201, type: Object })
  async generateStepUpOptions(@CurrentUser() user: CurrentUserData) {
    return this.passkeyService.generateStepUpOptions(
      user.userId,
      user.signInId,
    );
  }

  // Delete a registered passkey (requires auth and a fresh step-up assertion).
  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  @ApiResponse({ status: 200 })
  async deletePasskey(
    @CurrentUser() user: CurrentUserData,
    @Param('id') passkeyId: string,
    @Body() body: DeletePasskeyDto,
  ) {
    return this.passkeyService.deletePasskey(
      user.userId,
      passkeyId,
      body.authenticationResponse,
      user.signInId,
    );
  }

  private abuseMeta(req: Request) {
    return requestAbuseMeta(
      req as unknown as Parameters<typeof requestAbuseMeta>[0],
    );
  }
}
