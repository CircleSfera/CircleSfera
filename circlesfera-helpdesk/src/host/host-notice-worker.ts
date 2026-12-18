import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  HostClient,
  type HostFailure,
  HostUnavailableError,
} from './host-client.js';
import { type ClaimedNotice, HostNoticeOutbox } from './host-notices.js';
import { HostEndpoints } from './http-host-contracts.js';

/** How often the outbox is looked at for notices that are due. */
export const NOTICE_POLL_MS = 5_000;
/** The most notices taken at one look; they are sent side by side. */
export const NOTICE_BATCH = 20;
/**
 * How long a notice taken for an attempt is held from other instances: far
 * longer than an attempt can take, so only one that died is taken again.
 */
export const NOTICE_LEASE_MS = 5 * 60 * 1000;
/** The wait before the second attempt; it doubles after each failure. */
export const NOTICE_RETRY_BASE_MS = 30 * 1000;
/** The longest wait between two attempts. */
export const NOTICE_RETRY_CAP_MS = 60 * 60 * 1000;
/** After this many attempts a notice is no longer sent. */
export const NOTICE_MAX_ATTEMPTS = 24;
/** A notice this old is no longer sent, however few its attempts. */
export const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** How often the notices past their retention are deleted. */
export const NOTICE_PURGE_EVERY_MS = 60 * 60 * 1000;

/**
 * The wait after the failure of this attempt (1 for the first): the base
 * doubled for each earlier attempt, of which half and a random part of the
 * other half is kept, so that notices that failed together are not sent
 * again all at the same moment; then capped. Each wait is at least the
 * longest the one before could be, so the waits never shrink.
 */
export function retryDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const doubled = NOTICE_RETRY_BASE_MS * 2 ** (attempt - 1);
  return Math.min(
    NOTICE_RETRY_CAP_MS,
    Math.round(doubled / 2 + (random() * doubled) / 2),
  );
}

/**
 * Sends the notices of the outbox to the hosts, in this process: every
 * NOTICE_POLL_MS it takes the due ones and sends each with the signed
 * client. A 2xx answer delivers it; any other outcome sends it again later,
 * until NOTICE_MAX_ATTEMPTS or NOTICE_MAX_AGE_MS, after which it stays as
 * FAILED. A notice for an organization without a host is SKIPPED, never
 * sent. Several instances can run side by side: a notice is taken by one.
 */
@Injectable()
export class HostNoticeWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HostNoticeWorker.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;
  private nextPurgeAt = 0;

  constructor(
    @Inject(HostNoticeOutbox) private readonly outbox: HostNoticeOutbox,
    @Inject(HostEndpoints) private readonly endpoints: HostEndpoints,
    @Inject(HostClient) private readonly client: HostClient,
  ) {}

  onModuleInit(): void {
    this.schedule();
  }

  /** Stops looking, and waits for the look in progress to end. */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick().finally(() => {
        this.running = undefined;
        this.schedule();
      });
    }, NOTICE_POLL_MS);
    // The process can end while the worker waits.
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      this.logError('Host notices could not be looked at', error);
    }
  }

  /** The error's name only: a database error can quote the values. */
  private logError(what: string, error: unknown): void {
    const kind = error instanceof Error ? error.name : 'unknown';
    this.logger.error(`${what}: ${kind}`);
  }

  /** One look at the outbox: the due notices sent, old ones deleted. */
  async runOnce(): Promise<void> {
    const now = this.client.now();
    if (now >= this.nextPurgeAt) {
      this.nextPurgeAt = now + NOTICE_PURGE_EVERY_MS;
      await this.outbox.purge(now);
    }
    const notices = await this.outbox.claim(
      new Date(now),
      NOTICE_BATCH,
      new Date(now + NOTICE_LEASE_MS),
    );
    const outcomes = await Promise.allSettled(
      notices.map((notice) => this.deliver(notice)),
    );
    for (const [index, outcome] of outcomes.entries()) {
      // The Help Desk's own database failed: the notice is taken again once
      // its lease ends, and a host that had taken it drops it by its id.
      if (outcome.status === 'rejected') {
        this.logError(
          `Host notice ${notices[index].contract} for organization ${notices[index].organization} could not be handled`,
          outcome.reason,
        );
      }
    }
  }

  private async deliver(notice: ClaimedNotice): Promise<void> {
    let failure: HostFailure;
    try {
      const endpoint = await this.endpoints.endpointOf(
        notice.organizationId,
        notice.contract,
      );
      await this.client.notify(endpoint, notice.contract, {
        noticeId: notice.id,
        ...notice.payload,
      });
      await this.outbox.delivered(notice.id, new Date(this.client.now()));
      return;
    } catch (error) {
      if (!(error instanceof HostUnavailableError)) throw error;
      failure = error.reason;
    }
    if (failure === 'not-configured') {
      // No host is a state, not a failure: nothing is logged, and the
      // notice does not wait for a host that may never come.
      await this.outbox.stop(notice.id, 'SKIPPED', failure);
      return;
    }
    const now = this.client.now();
    if (
      notice.attempts >= NOTICE_MAX_ATTEMPTS ||
      now - notice.createdAt.getTime() >= NOTICE_MAX_AGE_MS
    ) {
      await this.outbox.stop(notice.id, 'FAILED', failure);
      this.logger.warn(
        `Host notice ${notice.contract} for organization ${notice.organization} given up: ${failure}`,
      );
      return;
    }
    await this.outbox.retryAt(
      notice.id,
      failure,
      new Date(now + retryDelayMs(notice.attempts)),
    );
  }
}
