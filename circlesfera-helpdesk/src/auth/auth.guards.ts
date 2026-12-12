import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { AuthErrorCode, authError } from './auth.errors.js';
import { SessionsService, type SignedIn } from './sessions.service.js';

export const SESSION_COOKIE = 'helpdesk_session';
/** The header every state-changing request carries: a form cannot set it. */
export const REQUEST_HEADER = 'x-helpdesk-request';

const IS_PUBLIC = 'helpdesk:public';
/** A route served without a session: health, and the sign-in before one. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

type SignedInRequest = Request & { signedIn?: SignedIn };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cross-site request forgery: a state-changing request must carry
 * `X-Helpdesk-Request: 1`, which only a script of an allowed origin can
 * send, and when it names its origin that must be HELPDESK_WEB_ORIGIN. The
 * SameSite=Strict cookie is the other half.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method)) return true;
    const origin = request.get('origin');
    if (
      request.get(REQUEST_HEADER) !== '1' ||
      (origin !== undefined && origin !== this.config.webOrigin)
    ) {
      throw authError(AuthErrorCode.REQUEST_REFUSED);
    }
    return true;
  }
}

/** Every route needs a live session, except those marked @Public(). */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionsService) private readonly sessions: SessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(
      IS_PUBLIC,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) return true;
    const request = context.switchToHttp().getRequest<SignedInRequest>();
    const token: unknown = request.cookies[SESSION_COOKIE];
    const signedIn =
      typeof token === 'string' ? await this.sessions.resolve(token) : null;
    if (signedIn === null) throw authError(AuthErrorCode.NOT_SIGNED_IN);
    request.signedIn = signedIn;
    return true;
  }
}

/** The signed-in agent of a request the SessionGuard let through. */
export const CurrentSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): SignedIn =>
    context.switchToHttp().getRequest<SignedInRequest>().signedIn as SignedIn,
);
