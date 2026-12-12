import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { SkipThrottle, ThrottlerGuard } from '@nestjs/throttler';
import type { CookieOptions, Response } from 'express';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { AuthErrorCode, authError } from './auth.errors.js';
import { CurrentSession, Public, SESSION_COOKIE } from './auth.guards.js';
import {
  AuthService,
  type ChallengeStep,
  type SecondFactorInput,
} from './auth.service.js';
import { RefusalFloorInterceptor } from './refusal-floor.js';
import { optionalStringField, stringField } from './request-body.js';
import { SESSION_ABSOLUTE_MS, type SignedIn } from './sessions.service.js';

// Bounds on what a body may carry. A password field allows four code units
// per character of the longest password, so a long one is refused by the
// length rule, not here.
const SLUG_MAX = 64;
const EMAIL_MAX = 254;
const PASSWORD_FIELD_MAX = 512;
const TOKEN_MAX = 128;
const CODE_MAX = 64;

/**
 * The agents' sign-in. The routes before a session are throttled per
 * address; those of a signed-in agent are not. Every refusal a handler gives
 * waits for the same floor (RefusalFloorInterceptor).
 */
@Controller('auth')
@UseGuards(ThrottlerGuard)
@UseInterceptors(RefusalFloorInterceptor)
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  @Public()
  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  signIn(@Body() body: unknown): Promise<ChallengeStep> {
    return this.auth.signIn({
      organization: stringField(body, 'organization', SLUG_MAX),
      email: stringField(body, 'email', EMAIL_MAX),
      password: stringField(body, 'password', PASSWORD_FIELD_MAX),
    });
  }

  @Public()
  @Post('accept-invitation')
  @HttpCode(HttpStatus.OK)
  acceptInvitation(@Body() body: unknown): Promise<ChallengeStep> {
    return this.auth.acceptInvitation({
      token: stringField(body, 'token', TOKEN_MAX),
      password: stringField(body, 'password', PASSWORD_FIELD_MAX),
    });
  }

  /** Returns the ten recovery codes, this once, and signs the agent in. */
  @Public()
  @Post('enroll')
  @HttpCode(HttpStatus.OK)
  async enroll(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ recoveryCodes: string[] }> {
    const { recoveryCodes, session } = await this.auth.enroll({
      challenge: stringField(body, 'challenge', TOKEN_MAX),
      code: stringField(body, 'code', CODE_MAX),
    });
    this.setSessionCookie(response, session);
    return { recoveryCodes };
  }

  /** A TOTP code or a recovery code, exactly one of them. */
  @Public()
  @Post('second-factor')
  @HttpCode(HttpStatus.NO_CONTENT)
  async secondFactor(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const challenge = stringField(body, 'challenge', TOKEN_MAX);
    const code = optionalStringField(body, 'code', CODE_MAX);
    const recoveryCode = optionalStringField(body, 'recoveryCode', CODE_MAX);
    let input: SecondFactorInput;
    if (code !== undefined && recoveryCode === undefined) {
      input = { challenge, code };
    } else if (code === undefined && recoveryCode !== undefined) {
      input = { challenge, recoveryCode };
    } else {
      throw authError(AuthErrorCode.INVALID_REQUEST);
    }
    this.setSessionCookie(response, await this.auth.secondFactor(input));
  }

  @SkipThrottle()
  @Get('me')
  me(@CurrentSession() signedIn: SignedIn) {
    const { agent, organization } = signedIn;
    return {
      agent: {
        id: agent.id,
        email: agent.email,
        name: agent.name,
        role: agent.role,
      },
      organization: { slug: organization.slug, name: organization.name },
    };
  }

  @SkipThrottle()
  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  async signOut(
    @CurrentSession() signedIn: SignedIn,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.signOut(signedIn);
    response.clearCookie(SESSION_COOKIE, this.cookieOptions());
  }

  @SkipThrottle()
  @Post('sign-out-everywhere')
  @HttpCode(HttpStatus.NO_CONTENT)
  async signOutEverywhere(
    @CurrentSession() signedIn: SignedIn,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.signOutEverywhere(signedIn);
    response.clearCookie(SESSION_COOKIE, this.cookieOptions());
  }

  private setSessionCookie(response: Response, token: string): void {
    response.cookie(SESSION_COOKIE, token, {
      ...this.cookieOptions(),
      maxAge: SESSION_ABSOLUTE_MS,
    });
  }

  /** Out of reach of scripts, never sent cross-site, HTTPS-only in production. */
  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.secureCookies,
      path: '/',
    };
  }
}
