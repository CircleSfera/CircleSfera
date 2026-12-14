import { createHash } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import {
  ORGANIZATION_SCOPE,
  type OrganizationScope,
  TEAM_CHANNEL,
  type TeamChannel,
} from './helpdesk-host.contracts.js';

/** The most requests one inbox may send without an account in an hour. */
export const GUEST_TICKETS_PER_ADDRESS_PER_HOUR = 3;
/** The most requests without an account an organization takes in an hour. */
export const GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR = 60;

/** How long a request waits for Redis before it is refused with a 503. */
export const GUEST_ADMISSION_DEADLINE_MS = 2000;

const WINDOW_SECONDS = 60 * 60;

/**
 * An address written the one way that reaches the same inbox: lower case,
 * without a +tag, and for Gmail without dots and with googlemail.com as
 * gmail.com. Used only to count, never stored or sent to.
 */
export function canonicalAddress(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at < 1) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  const tag = local.indexOf('+');
  if (tag > 0) local = local.slice(0, tag);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * How many requests without an account the Help Desk takes: a few an hour
 * per inbox, and a ceiling an hour per organization. Each counter is one
 * atomic increment in Redis whose hour starts with its first request, so
 * requests arriving together cannot all slip under it. The key holds a hash
 * of the address, never the address. Without Redis no request is taken: the
 * form is never left without a limit. The first time the organization's
 * ceiling refuses a request in its hour, the team is told, once.
 */
@Injectable()
export class HelpdeskGuestLimit {
  private readonly logger = new Logger(HelpdeskGuestLimit.name);

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ORGANIZATION_SCOPE)
    private readonly organization: OrganizationScope,
    @Inject(TEAM_CHANNEL) private readonly teamChannel: TeamChannel,
  ) {}

  /**
   * Counts one request of this address, or refuses it (429 or 503). Redis
   * that does not answer within the deadline is Redis that is down: 503.
   * Whatever it answers later is not waited for, and asks nothing more.
   */
  async admit(email: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const state = { expired: false };
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        state.expired = true;
        reject(this.unavailable());
      }, GUEST_ADMISSION_DEADLINE_MS);
    });
    const counted = this.countBoth(email, state);
    // Settled after the deadline, its outcome concerns nobody.
    counted.catch(() => undefined);
    try {
      await Promise.race([counted, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async countBoth(
    email: string,
    state: { expired: boolean },
  ): Promise<void> {
    const organizationId = this.organization.current();
    const prefix = `helpdesk:guest:${organizationId}`;

    // The inbox first: one that is over its limit does not use up the
    // ceiling everyone else shares.
    const perAddress = await this.count(
      `${prefix}:addr:${digest(canonicalAddress(email))}`,
    );
    // Refused already: the organization's counter is left as it is.
    if (state.expired) throw this.unavailable();
    if (perAddress > GUEST_TICKETS_PER_ADDRESS_PER_HOUR) {
      throw new HttpException(
        'Too many requests from this address',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const perOrganization = await this.count(`${prefix}:org`);
    if (perOrganization > GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR) {
      // Beside the refusal, never in its way: the answer is 429 whether the
      // team is told or not, and does not wait for it.
      this.tellTeamOnce(`${prefix}:org`).catch((err: unknown) => {
        this.logger.warn(
          `Team not told of the ceiling of requests without an account: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      });
      throw new HttpException(
        'Too many requests right now: try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  // The first refusal of the organization's hour tells the team. The mark
  // is set with NX, so of refusals arriving together only one sets it, and
  // it lasts until the hour of the counter is over, so later refusals in
  // that hour find it. Nothing of the request goes with it.
  private async tellTeamOnce(counterKey: string): Promise<void> {
    const left = await this.redis.ttl(counterKey);
    const first = await this.redis.set(
      `${counterKey}:ceiling-told`,
      '1',
      'EX',
      left > 0 ? left : WINDOW_SECONDS,
      'NX',
    );
    if (first !== 'OK') return;
    await this.teamChannel.guestCeilingReached({
      perHour: GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR,
    });
  }

  // One more on the counter, in one transaction with its expiry. NX gives
  // the expiry only to a new counter, so the hour is never moved on.
  private async count(key: string): Promise<number> {
    let results: [Error | null, unknown][] | null;
    try {
      results = await this.redis
        .multi()
        .incr(key)
        .expire(key, WINDOW_SECONDS, 'NX')
        .exec();
    } catch (err: unknown) {
      results = null;
      this.logger.warn(
        `Limit of requests without an account unavailable: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
    const [increment] = results ?? [];
    const value = Number(increment?.[1]);
    if (
      !results ||
      results.some(([error]) => error) ||
      !Number.isFinite(value)
    ) {
      throw this.unavailable();
    }
    return value;
  }

  private unavailable() {
    return new ServiceUnavailableException(
      'Requests without an account cannot be taken right now',
    );
  }
}
