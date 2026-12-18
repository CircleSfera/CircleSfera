import type { INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import { HELPDESK_HOST_CSRF_EXEMPT_PATHS } from './csrf.config.js';

/**
 * While the Help Desk's signing secret is not set, its routes do not exist,
 * and nothing of a call to them is read: answered 404 here, before any body
 * parser, so a large or broken body costs nothing and tells nothing. The
 * paths are the routes the Help Desk calls, the same as the write protection
 * leaves out, and no other. Registered before the application's parsers
 * (useBodyParsers); the routes' guard keeps the same check.
 */
export function useHelpdeskHostGate(
  app: INestApplication,
  config: Pick<ConfigService, 'get'>,
): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    const path = (req.originalUrl || req.url || '').split('?')[0];
    const normalized = path.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
    if (!HELPDESK_HOST_CSRF_EXEMPT_PATHS.has(normalized)) return next();
    const secret = (
      config.get<string>('HELPDESK_HOST_SIGNING_SECRET') ?? ''
    ).trim();
    if (secret) return next();
    // What is left of the body is drained by the server, never parsed.
    res.status(404).json({ statusCode: 404, message: 'Not Found' });
  });
}
