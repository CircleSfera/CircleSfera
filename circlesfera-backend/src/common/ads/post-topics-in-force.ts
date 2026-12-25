import { POST_TOPICS_IN_FORCE_FROM } from '@circlesfera/shared';

/**
 * Whether posts may be given a topic, and ads chosen by it: from the day the
 * Privacy Policy says so.
 */
export function topicsInForce(now: number = Date.now()): boolean {
  return now >= Date.parse(`${POST_TOPICS_IN_FORCE_FROM}T00:00:00.000Z`);
}
