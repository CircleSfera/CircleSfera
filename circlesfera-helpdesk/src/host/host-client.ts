import { Logger } from '@nestjs/common';
import {
  ORGANIZATION_HEADER,
  SIGNATURE_HEADER,
  signHostRequest,
} from './host-signature.js';

/**
 * How long a host has to answer a call, the reading of its answer included.
 * A notice's answer is not read: for a notice it is the time to its status.
 */
export const HOST_CALL_TIMEOUT_MS = 3_000;
/** The largest answer read from a host; a larger one is a failure. */
export const HOST_RESPONSE_MAX_BYTES = 1024 * 1024;

/** Why a call to a host gave nothing usable. Never says more than this. */
export type HostFailure =
  | 'not-configured'
  | 'invalid-endpoint'
  | 'unreadable-secret'
  | 'timeout'
  | 'network'
  | 'status'
  | 'too-large'
  | 'invalid-json'
  | 'invalid-response';

/**
 * The host of the organization could not be reached, or gave no usable
 * answer. Its message can be shown to an agent as it is: it names no host,
 * no secret and nothing of the call.
 */
export class HostUnavailableError extends Error {
  constructor(
    readonly contract: string,
    readonly reason: HostFailure,
  ) {
    super(
      'The product this Help Desk serves did not answer. Try again in a moment.',
    );
    this.name = 'HostUnavailableError';
  }
}

/** Where and how one organization's host is called. */
export interface HostEndpoint {
  /** The organization's slug, sent with every call. */
  organization: string;
  /** An origin and an optional path, without a trailing slash. */
  baseUrl: string;
  /**
   * The signing secrets, in the clear, never logged: the current one first,
   * then the previous one while it is still valid.
   */
  secrets: readonly string[];
}

export interface HostClientOptions {
  fetch?: typeof fetch;
  /** The time, in milliseconds since the epoch. */
  now?: () => number;
  timeoutMs?: number;
  maxBytes?: number;
  /** Where a failure is written: the contract, the organization, the reason. */
  warn?: (line: string) => void;
}

/**
 * Reads an answer as text, at most `maxBytes` of it: a larger answer is
 * refused while it arrives, whatever its Content-Length says.
 */
async function readCapped(
  response: Response,
  maxBytes: number,
  contract: string,
): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) {
    await response.body?.cancel();
    throw new HostUnavailableError(contract, 'too-large');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new HostUnavailableError(contract, 'too-large');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Calls one contract of a host: `POST {baseUrl}/{contract}` with a JSON body,
 * signed with the organization's secrets. Anything but a timely 2xx answer of
 * valid JSON that `read` accepts throws HostUnavailableError. A failure is
 * logged with the contract, the organization and the reason only: never the
 * secret, the body or the answer, which can hold personal data.
 */
export class HostClient {
  private readonly fetch: typeof fetch;
  /** The time, in milliseconds since the epoch, as the calls are signed with it. */
  readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly warn: (line: string) => void;

  constructor(options: HostClientOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? HOST_CALL_TIMEOUT_MS;
    this.maxBytes = options.maxBytes ?? HOST_RESPONSE_MAX_BYTES;
    const logger = new Logger(HostClient.name);
    this.warn = options.warn ?? ((line) => logger.warn(line));
  }

  async call<T>(
    endpoint: HostEndpoint,
    contract: string,
    payload: object,
    read: (answer: unknown) => T | undefined,
  ): Promise<T> {
    try {
      const text = await this.send(endpoint, contract, payload, (response) =>
        readCapped(response, this.maxBytes, contract),
      );
      let answer: unknown;
      try {
        answer = JSON.parse(text);
      } catch {
        throw new HostUnavailableError(contract, 'invalid-json');
      }
      const value = read(answer);
      if (value === undefined) {
        throw new HostUnavailableError(contract, 'invalid-response');
      }
      return value;
    } catch (error) {
      // Only a reader that throws instead of refusing gets here otherwise.
      throw this.failure(
        endpoint.organization,
        contract,
        error instanceof HostUnavailableError
          ? error.reason
          : 'invalid-response',
      );
    }
  }

  /**
   * Sends a call whose answer is not read: a 2xx status in time is taken,
   * whatever body follows it, and that body is dropped unread so the
   * connection is let go. A large or slow body is no failure: the host has
   * taken the notice by then. Anything else throws HostUnavailableError,
   * logged as `call` logs it.
   */
  async notify(
    endpoint: HostEndpoint,
    contract: string,
    payload: object,
  ): Promise<void> {
    try {
      await this.send(endpoint, contract, payload, async (response) => {
        // Not waited for, and a body that cannot be dropped changes nothing.
        response.body?.cancel().catch(() => {});
      });
    } catch (error) {
      // send throws HostUnavailableError only.
      throw this.failure(
        endpoint.organization,
        contract,
        (error as HostUnavailableError).reason,
      );
    }
  }

  /** Logs a failed call, by contract, organization and reason only. */
  failure(
    organization: string,
    contract: string,
    reason: HostFailure,
  ): HostUnavailableError {
    this.warn(
      `Host call ${contract} for organization ${organization} failed: ${reason}`,
    );
    return new HostUnavailableError(contract, reason);
  }

  /**
   * Posts the call and hands a 2xx answer to `take`, inside the time the
   * call has: a non-2xx answer, a timeout or a network error throws
   * HostUnavailableError, as does `take`.
   */
  private async send<T>(
    endpoint: HostEndpoint,
    contract: string,
    payload: object,
    take: (response: Response) => Promise<T>,
  ): Promise<T> {
    const body = JSON.stringify(payload);
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.fetch(`${endpoint.baseUrl}/${contract}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // Signed afresh for every send, over a new nonce: a notice sent
          // again is a new call to the host, which refuses a nonce it saw.
          [SIGNATURE_HEADER]: signHostRequest(
            endpoint.secrets,
            { organization: endpoint.organization, contract, body },
            this.now() / 1000,
          ),
          [ORGANIZATION_HEADER]: endpoint.organization,
        },
        body,
        // A host that moves its endpoint says so in its settings, not with
        // a redirect: a redirect could send the signed call elsewhere.
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HostUnavailableError(contract, 'status');
      }
      return await take(response);
    } catch (error) {
      if (error instanceof HostUnavailableError) throw error;
      throw new HostUnavailableError(
        contract,
        signal.aborted ? 'timeout' : 'network',
      );
    }
  }
}
