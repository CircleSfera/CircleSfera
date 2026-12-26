import type { Prisma } from '@prisma/client';

export const OUTBOX_LEASE_DURATION_MS = 60 * 1000; // 60 seconds lease
// A queue that does not answer is tried again on each of the next rounds, and
// then every minute for a day: what waits here was promised together with a
// change already made.
export const OUTBOX_QUICK_RETRIES = 10;
export const OUTBOX_RETRY_DELAY_MS = 60 * 1000;
export const OUTBOX_MAX_RETRIES = 24 * 60;
export const OUTBOX_BATCH_SIZE = 50;

export interface EnqueueOutboxEventDto {
  queueName: string;
  eventName: string;
  payload: Record<string, unknown>;
  options?: {
    jobId?: string;
    priority?: number;
    delay?: number;
    attempts?: number;
    backoff?: unknown;
    removeOnComplete?: boolean | number;
    removeOnFail?: boolean | number;
    [key: string]: unknown;
  };
}

export type OutboxDelegate = Prisma.TransactionClient['outboxEvent'];
