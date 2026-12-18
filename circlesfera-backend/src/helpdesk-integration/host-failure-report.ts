import * as Sentry from '@sentry/nestjs';

/**
 * What failed: a call, a notice, or the record that a notice was acted on
 * (the notice itself was carried out).
 */
export type HostFailureKind = 'call' | 'notice' | 'notice record';

/**
 * A Help Desk call or notice CircleSfera failed to carry out, or a notice it
 * carried out and failed to remember. It stands in for the error that
 * failed it, which is never sent: a message of the database or of a
 * provider can quote what the call carried (an address, a ticket's text).
 * It carries the contract and the name of that error only.
 */
export class HelpdeskHostFailure extends Error {
  constructor(
    readonly what: HostFailureKind,
    readonly contract: string,
    readonly errorName: string,
  ) {
    super(`Help Desk ${what} ${contract} failed: ${errorName}`);
    this.name = 'HelpdeskHostFailure';
  }
}

/** The name of an error, and nothing else it says. */
export function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Sends a failure to the error tracker: the application's filter leaves out
 * HTTP errors (a failed call or notice is answered 503), and a notice not
 * remembered is answered as taken, so without this a failure that keeps
 * happening would be seen in the logs only. One issue per contract and kind
 * of error.
 */
export function reportHostFailure(
  what: HostFailureKind,
  contract: string,
  error: unknown,
): string {
  const errorName = errorNameOf(error);
  Sentry.captureException(new HelpdeskHostFailure(what, contract, errorName), {
    tags: { area: 'helpdesk-host', contract },
    fingerprint: ['helpdesk-host-failure', what, contract, errorName],
  });
  return errorName;
}
