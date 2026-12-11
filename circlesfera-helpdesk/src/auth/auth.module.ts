import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AUTH_CONFIG, loadAuthConfig } from './auth.config.js';
import { AuthController } from './auth.controller.js';
import { CsrfGuard, SessionGuard } from './auth.guards.js';
import { AuthService } from './auth.service.js';
import { PACER, RefusalFloorInterceptor, realPacer } from './refusal-floor.js';
import { SessionsService } from './sessions.service.js';

/** Requests to the routes before a session, per address and minute. */
export const AUTH_THROTTLE_LIMIT = 20;

@Module({
  imports: [
    // In memory: the Help Desk runs as one instance.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: AUTH_THROTTLE_LIMIT }]),
  ],
  controllers: [AuthController],
  providers: [
    // Read when the app starts: a missing or malformed setting stops it.
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    { provide: PACER, useValue: realPacer },
    RefusalFloorInterceptor,
    SessionsService,
    AuthService,
    // In this order: a forged request is refused before anything is looked
    // up, then every route needs a session unless it is @Public().
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
})
export class AuthModule {}
