import type { Prisma } from '@prisma/client';

export const OUTBOX_LEASE_DURATION_MS = 60 * 1000; // 60 seconds lease
export const OUTBOX_MAX_RETRIES = 5;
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
