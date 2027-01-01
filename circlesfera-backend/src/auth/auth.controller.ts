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
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { requestAbuseMeta } from '../abuse/device-signal.service.js';
import {
  ACCESS_TOKEN_COOKIE,
  accessTokenCookieOptions,
  CLEAR_CACHED_FILES,
  clearCookieOptions,
  REFRESH_TOKEN_COOKIE,
  refreshTokenCookieOptions,
} from '../common/config/cookie.config.js';
import { MemberAllowed } from '../team/member-allowed.decorator.js';
import { AuthService } from './auth.service.js';
import {
  AuthSessionsService,
  RENEWAL_ID_HEADER,
} from './auth-sessions.service.js';
import {
  CurrentUser,
  type CurrentUserData,
} from './decorators/current-user.decorator.js';
import {
  ChangePasswordDto,
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  RequestResetDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/index.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { PasswordsService } from './passwords.service.js';
import { RegistrationService } from './registration.service.js';

// How many password changes one address may try a minute: fewer than
// sign-ins, since each one checks the current password of a session that is
// already open.
export function changePasswordPerMinute(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return env.NODE_ENV !== 'production' ? 100 : 5;
}

// Handles authentication endpoints: register, login, token refresh, logout, email verification, and password reset.
// The application-wide throttler guard applies each route's limit once per request.
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(RegistrationService)
    private readonly registrations: RegistrationService,
    @Inject(PasswordsService) private readonly passwords: PasswordsService,
    @Inject(AuthSessionsService) private readonly sessions: AuthSessionsService,
  ) {}

  // Read the refresh token from the http-only cookie.
  // Falls back to the request body for backwards compatibility.
  private getRefreshToken(
    req: Request,
    body?: { refreshToken?: string },
  ): string {
    const cookies = req.cookies as Record<string, string> | undefined;
    return cookies?.[REFRESH_TOKEN_COOKIE] || body?.refreshToken || '';
  }

  // Whether an account can be created now, asked by the public pages to offer
  // the sign-up or the waitlist.
  @Get('registration')
  @ApiResponse({ status: 200 })
  async registration(): Promise<{ open: boolean }> {
    return { open: await this.registrations.isRegistrationOpen() };
  }

  // Register a new user and return JWT tokens as HTTP-only cookies.
  @Post('register')
  @Throttle({
    short: {
      limit:
        Number(process.env.THROTTLE_AUTH_LIMIT) ||
        (process.env.NODE_ENV !== 'production' ? 1000 : 30),
      ttl: 60000,
    },
  })
  @ApiResponse({ status: 201 })
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ message: string }> {
    const tokens = await this.registrations.register(dto, this.abuseMeta(req));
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
    return { message: 'Registration successful' };
  }

  // Authenticate with email/username and password. Sets tokens as HTTP-only cookies.
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: {
      limit:
        Number(process.env.THROTTLE_AUTH_LIMIT) ||
        (process.env.NODE_ENV !== 'production' ? 1000 : 30),
      ttl: 60000,
    },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ message: string }> {
    const tokens = await this.authService.login(dto, this.abuseMeta(req));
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
    return { message: 'Login successful' };
  }

  // Rotate tokens. Reads refresh token from cookie (or body for backward compat).
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: {
      limit:
        Number(process.env.THROTTLE_AUTH_LIMIT) ||
        (process.env.NODE_ENV !== 'production' ? 1000 : 60),
      ttl: 60000,
    },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async refresh(
    @Req() req: Request,
    @Body() body: RefreshTokenDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ message: string }> {
    const refreshToken = this.getRefreshToken(req, body);
    const tokens = await this.sessions.refreshToken(
      { refreshToken },
      this.abuseMeta(req),
      req.get(RENEWAL_ID_HEADER),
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
    return { message: 'Tokens refreshed' };
  }

  // Revoke a refresh token and clear auth cookies (requires authentication).
  @Post('logout')
  @MemberAllowed('session')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  async logout(
    @CurrentUser() user: CurrentUserData,
    @Req() req: Request,
    @Body() body: RefreshTokenDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const refreshToken = this.getRefreshToken(req, body);
    await this.sessions.logout(user.userId, refreshToken);
    res.clearCookie(ACCESS_TOKEN_COOKIE, clearCookieOptions);
    res.clearCookie(REFRESH_TOKEN_COOKIE, clearCookieOptions);
    // The browser keeps the files it was shown; signed out, they must not
    // open from its cache without the session check.
    res.setHeader('Clear-Site-Data', CLEAR_CACHED_FILES);
  }

  // Verify user's email with a one-time token.
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: {
      limit: process.env.NODE_ENV !== 'production' ? 100 : 5,
      ttl: 60000,
    },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.registrations.verifyEmail(dto);
  }

  // Resend the email verification link (authenticated).
  @Post('resend-verification')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: {
      limit: process.env.NODE_ENV !== 'production' ? 100 : 3,
      ttl: 60000,
    },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async resendVerification(@CurrentUser() user: CurrentUserData) {
    return this.registrations.resendVerification(user.userId, user.signInId);
  }

  // Request a password reset email.
  @Post('request-reset')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: {
      limit: process.env.NODE_ENV !== 'production' ? 100 : 3,
      ttl: 60000,
    },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async requestReset(@Body() dto: RequestResetDto) {
    return this.passwords.requestPasswordReset(dto);
  }

  // Reset password using a valid reset token.
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: {
      limit: process.env.NODE_ENV !== 'production' ? 100 : 5,
      ttl: 60000,
    },
  })
  @ApiResponse({ status: HttpStatus.OK })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.passwords.resetPassword(dto);
  }

  // Change the password of the session's sign-in, given the current one.
  // Closed to a session acting as a Profile the person works on as a team
  // member: the account's credentials stay with its own sessions. Each try
  // checks a password, so few are allowed from one address; the service
  // also counts wrong ones per sign-in.
  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ short: { limit: changePasswordPerMinute(), ttl: 60_000 } })
  @ApiResponse({ status: HttpStatus.OK })
  async changePassword(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    return this.passwords.changePassword(user, dto);
  }

  // Get all active sessions for the current user.
  @Get('sessions')
  @MemberAllowed('session')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async getSessions(@CurrentUser() user: CurrentUserData) {
    return this.sessions.getUserSessions(user.userId, user.sessionId);
  }

  // Close every session of the account but the one that asks.
  @Delete('sessions/other')
  @MemberAllowed('session')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async revokeOtherSessions(@CurrentUser() user: CurrentUserData) {
    return this.sessions.revokeOtherSessions(user.userId, user.sessionId);
  }

  // Revoke a specific active session by ID.
  @Delete('sessions/:id')
  @MemberAllowed('session')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async revokeSession(
    @Param('id') sessionId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.sessions.revokeSession(user.userId, sessionId);
  }

  private abuseMeta(req: Request) {
    return requestAbuseMeta(
      req as unknown as Parameters<typeof requestAbuseMeta>[0],
    );
  }
}
