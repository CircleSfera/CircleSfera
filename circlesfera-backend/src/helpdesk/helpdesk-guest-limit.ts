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
} from './helpdesk-host.contracts.js';

/** The most requests one inbox may send without an account in an hour. */
export const GUEST_TICKETS_PER_ADDRESS_PER_HOUR = 3;
/** The most requests without an account an organization takes in an hour. */
export const GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR = 60;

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
 * form is never left without a limit.
 */
@Injectable()
export class HelpdeskGuestLimit {
  private readonly logger = new Logger(HelpdeskGuestLimit.name);

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ORGANIZATION_SCOPE)
    private readonly organization: OrganizationScope,
  ) {}

  /** Counts one request of this address, or refuses it (429 or 503). */
  async admit(email: string): Promise<void> {
    const organizationId = this.organization.current();
    const prefix = `helpdesk:guest:${organizationId}`;

    // The inbox first: one that is over its limit does not use up the
    // ceiling everyone else shares.
    const perAddress = await this.count(
      `${prefix}:addr:${digest(canonicalAddress(email))}`,
    );
    if (perAddress > GUEST_TICKETS_PER_ADDRESS_PER_HOUR) {
      throw new HttpException(
        'Too many requests from this address',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const perOrganization = await this.count(`${prefix}:org`);
    if (perOrganization > GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR) {
      throw new HttpException(
        'Too many requests right now: try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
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
      throw new ServiceUnavailableException(
        'Requests without an account cannot be taken right now',
      );
    }
    return value;
  }
}
