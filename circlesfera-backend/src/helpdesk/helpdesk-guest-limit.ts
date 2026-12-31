import { createHash, randomUUID } from 'node:crypto';
import { ErrorCode } from '@circlesfera/shared';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppException } from '../common/errors/app.exception.js';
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

const limitReached = (message: string) =>
  new AppException(
    ErrorCode.TICKETS_LIMIT_REACHED,
    HttpStatus.TOO_MANY_REQUESTS,
    message,
  );

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * Sets the mark (KEYS[2]) to this claim's token, only if no mark is there,
 * expiring at the same millisecond as the counter (KEYS[1]). A counter that
 * has expired, or has no expiry, gets no mark. 1 when claimed, else 0.
 */
export const CLAIM_CEILING_MARK_SCRIPT = `
local left = redis.call('PTTL', KEYS[1])
if left <= 0 then return 0 end
if redis.call('SET', KEYS[2], ARGV[1], 'NX', 'PX', left) then return 1 end
return 0
`;

/** Deletes the mark (KEYS[1]) only while it holds this claim's token. */
export const RELEASE_CEILING_MARK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** Claims the mark of the counter's hour: true for the one claim that wins. */
export async function claimCeilingMark(
  redis: Pick<Redis, 'eval'>,
  counterKey: string,
  markKey: string,
  token: string,
): Promise<boolean> {
  const claimed = await redis.eval(
    CLAIM_CEILING_MARK_SCRIPT,
    2,
    counterKey,
    markKey,
    token,
  );
  return Number(claimed) === 1;
}

/** Gives the mark back, unless it is no longer this claim's. */
export async function releaseCeilingMark(
  redis: Pick<Redis, 'eval'>,
  markKey: string,
  token: string,
): Promise<void> {
  await redis.eval(RELEASE_CEILING_MARK_SCRIPT, 1, markKey, token);
}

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
      throw limitReached('Too many requests from this address');
    }
    const perOrganization = await this.count(`${prefix}:org`);
    // Answered 503 already: a count that arrives after the deadline starts
    // nothing, the team's alert included.
    if (state.expired) throw this.unavailable();
    if (perOrganization > GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR) {
      // Beside the refusal, never in its way: the answer is 429 whether the
      // team is told or not, and does not wait for it.
      this.tellTeamOnce(`${prefix}:org`).catch((err: unknown) => {
        this.logger.warn(
          `Team not told of the ceiling of requests without an account: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      });
      throw limitReached('Too many requests right now: try again later');
    }
  }

  // The first refusal of the organization's hour tells the team. Its mark
  // is claimed in one step with the counter's own expiry (claimCeilingMark),
  // so of refusals arriving together only one claims it, and it ends exactly
  // when the hour of the counter does. A delivery that fails gives the mark
  // back, so a later refusal of the same hour tries again. Nothing of the
  // request goes with it.
  private async tellTeamOnce(counterKey: string): Promise<void> {
    const markKey = `${counterKey}:ceiling-told`;
    const token = randomUUID();
    if (!(await claimCeilingMark(this.redis, counterKey, markKey, token))) {
      return;
    }
    let told = false;
    try {
      told = await this.teamChannel.guestCeilingReached({
        perHour: GUEST_TICKETS_PER_ORGANIZATION_PER_HOUR,
      });
    } finally {
      if (!told) await releaseCeilingMark(this.redis, markKey, token);
    }
    if (!told) throw new Error('the team channel did not take the alert');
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
