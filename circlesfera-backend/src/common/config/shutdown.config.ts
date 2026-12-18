import type { INestApplication } from '@nestjs/common';

// The signals a stop sends: Docker's SIGTERM, and Ctrl+C when run by hand.
export const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

// On a stop the API closes in order before it exits. While the queue workers
// finish their running jobs (onModuleDestroy) it keeps answering requests;
// then the socket servers and the HTTP server close, and last the database
// and Redis connections (onApplicationShutdown). The process then exits with
// code 0, so the 'exit' handlers run and buffered logs are flushed. A stop
// that takes longer than the container's grace period is still cut by the
// runtime.
export function useShutdownHooks(app: INestApplication): void {
  app.enableShutdownHooks([...STOP_SIGNALS], { useProcessExit: true });
}
