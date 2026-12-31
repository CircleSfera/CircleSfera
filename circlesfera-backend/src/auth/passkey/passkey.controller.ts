import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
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
import { SignInProofDto } from '../sign-ins/dto/sign-in-proof.dto.js';
import { SignInProofs } from '../sign-ins/sign-in-proofs.js';
import { codeTriesPerMinute } from '../two-factor/two-factor.controller.js';
import {
  AuthenticatePasskeyDto,
  GetPasskeyOptionsDto,
  RegisterPasskeyDto,
} from './dto/passkey.dto.js';
import { PasskeyService, passkeySignInRefused } from './passkey.service.js';

/**
 * How many passkey sign-in calls one IP may make a minute, to login-options
 * and to login-verify each. Every login-options call keeps a challenge in
 * Redis for five minutes, whoever asks, and production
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

// How many proofs one address may send a minute; those of one sign-in with a
// wrong password are counted apart, whatever the address.
const PROOF_THROTTLE = { short: { limit: codeTriesPerMinute(), ttl: 60_000 } };

// REST controller for FIDO2/WebAuthn passkey registration and authentication.
@Controller('auth/passkey')
export class PasskeyController {
  constructor(
    private readonly passkeyService: PasskeyService,
    private readonly authService: AuthService,
    @Inject(SignInProofs) private readonly proofs: SignInProofs,
  ) {}

  // List all registered passkeys for the current user.
  @UseGuards(JwtAuthGuard)
  @Get()
  @ApiResponse({ status: 200 })
  async listPasskeys(@CurrentUser() user: CurrentUserData) {
    return this.passkeyService.getUserPasskeys(user.userId, user.signInId);
  }

  // Generate WebAuthn registration options (requires auth, and the password
  // or a passkey of the sign-in: without these options none can be added).
  @UseGuards(JwtAuthGuard)
  @Post('register-options')
  @Throttle(PROOF_THROTTLE)
  @ApiResponse({ status: 201, type: Object })
  async generateRegistrationOptions(
    @CurrentUser() user: CurrentUserData,
    @Body() proof: SignInProofDto,
  ) {
    return this.proofs.whileProven(user, proof, () =>
      this.passkeyService.generateRegistrationOptions(
        user.userId,
        undefined,
        user.signInId,
      ),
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
      user,
      body.registrationResponse,
    );
  }

  // Generate WebAuthn authentication options for passwordless login: the
  // same for everyone. An email sent with it is accepted and not read.
  @Post('login-options')
  @Throttle(PASSKEY_SIGN_IN_THROTTLE)
  @ApiResponse({ status: 201, type: Object })
  async generateAuthenticationOptions(@Body() _dto: GetPasskeyOptionsDto) {
    return this.passkeyService.generateAuthenticationOptions('anyone');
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
      'anyone',
      body.authenticationResponse,
    );

    if (result.verified && result.userId) {
      const tokens = await this.authService.loginById(
        result.userId,
        { ...this.abuseMeta(req), visitorId: body.visitorId },
        result.signInId,
        result.passkeyId,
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

  // Delete a registered passkey (requires auth, and the password or a passkey
  // of the sign-in: whoever has no passkey at hand can remove one too).
  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  @Throttle(PROOF_THROTTLE)
  @ApiResponse({ status: 200 })
  async deletePasskey(
    @CurrentUser() user: CurrentUserData,
    @Param('id') passkeyId: string,
    @Body() proof: SignInProofDto,
  ) {
    const proven = await this.proofs.assert(user, proof);
    return this.passkeyService.deletePasskey(
      user.userId,
      passkeyId,
      user.signInId,
      (tx) => this.proofs.assertStill(tx, proven),
    );
  }

  private abuseMeta(req: Request) {
    return requestAbuseMeta(
      req as unknown as Parameters<typeof requestAbuseMeta>[0],
    );
  }
}
