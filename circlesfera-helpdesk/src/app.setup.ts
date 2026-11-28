import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

export const API_PREFIX = 'api/v1';

/** What every start of the server sets on the app, tests included. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(API_PREFIX);
  // Express names itself in every answer; nothing needs to know.
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  // The security headers, for an API that serves no page of its own.
  app.use(helmet());
  // The session cookie is read from here (SessionGuard).
  app.use(cookieParser());
  app.enableShutdownHooks();
  return app;
}
