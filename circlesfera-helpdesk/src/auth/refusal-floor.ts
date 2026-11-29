import { performance } from 'node:perf_hooks';
import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, from, mergeMap, type Observable, throwError } from 'rxjs';

/**
 * How long a refused sign-in answer takes at least, from the start of its
 * handler: an unknown organization or email, a wrong password and a locked
 * agent all answer after the same time, whatever the work behind each.
 */
export const REFUSAL_FLOOR_MS = 500;

/** The clock and the wait the floor uses; a test passes its own. */
export interface Pacer {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const PACER = Symbol('PACER');

export const realPacer: Pacer = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Holds every refusal of the routes it is on until the floor is reached. */
@Injectable()
export class RefusalFloorInterceptor implements NestInterceptor {
  constructor(@Inject(PACER) private readonly pacer: Pacer) {}

  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    const started = this.pacer.now();
    return next.handle().pipe(
      catchError((error: unknown) => {
        const left = started + REFUSAL_FLOOR_MS - this.pacer.now();
        return from(this.pacer.sleep(Math.max(0, left))).pipe(
          mergeMap(() => throwError(() => error)),
        );
      }),
    );
  }
}
