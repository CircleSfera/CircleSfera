import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

export const API_PREFIX = 'api/v1';

/**
 * How many proxies in front of the server to trust (HELPDESK_TRUST_PROXY):
 * with n, the address of a request is the one the n-th proxy saw, read from
 * X-Forwarded-For; with 0, the default, it is the socket's and the header is
 * ignored. The throttle keys on it. Stops the start when it is not a whole
 * number of 0 or more.
 */
export function trustedProxyHops(env: NodeJS.ProcessEnv = process.env) {
  const value = env.HELPDESK_TRUST_PROXY;
  if (value === undefined || value === '') return 0;
  if (!/^\d+$/.test(value)) {
    throw new Error('HELPDESK_TRUST_PROXY must be a whole number of 0 or more');
  }
  return Number(value);
}

/** What every start of the server sets on the app, tests included. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(API_PREFIX);
  const express = app.getHttpAdapter().getInstance();
  // Express names itself in every answer; nothing needs to know.
  express.disable('x-powered-by');
  express.set('trust proxy', trustedProxyHops());
  // The security headers, for an API that serves no page of its own.
  app.use(helmet());
  // The session cookie is read from here (SessionGuard).
  app.use(cookieParser());
  app.enableShutdownHooks();
  return app;
}
