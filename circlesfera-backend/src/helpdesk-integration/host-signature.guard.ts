import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Post,
  ServiceUnavailableException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ApiResponse } from '@nestjs/swagger';
import type { Redis } from 'ioredis';
import { DEFAULT_HELPDESK_HOST_ORGANIZATION } from '../common/config/env.validation.js';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import type { HostContractPath } from './helpdesk-host-paths.js';
import {
  checkHostSignature,
  ORGANIZATION_HEADER,
  SIGNATURE_HEADER,
  SIGNATURE_TOLERANCE_SECONDS,
} from './host-signature.js';

const CONTRACT_KEY = 'helpdesk-host:contract';

/**
 * How long a nonce taken is remembered: longer than any time a call can be
 * taken in. A call is good from 300 seconds before its time to 300 after,
 * so 600 seconds at most from the first time it is seen; a margin on top.
 */
export const SEEN_NONCE_SECONDS = 3 * SIGNATURE_TOLERANCE_SECONDS;

/** The Redis key that marks a call's nonce as taken. */
export const seenNonceKey = (nonce: string) => `helpdesk-host:nonce:${nonce}`;

/**
 * A route of a host contract: `POST <contract>`, answering 200 (or the
 * status given), and signed for that same contract, so a call signed for
 * one contract is never taken by another.
 */
export function HostContractRoute(
  contract: HostContractPath,
  status: HttpStatus = HttpStatus.OK,
) {
  return applyDecorators(
    Post(contract),
    HttpCode(status),
    ApiResponse({ status }),
    SetMetadata(CONTRACT_KEY, contract),
  );
}

/** Why a call was refused, as the log names it: never what it carried. */
type Refusal =
  | 'organization'
  | 'no-signature'
  | 'no-body'
  | 'malformed'
  | 'stale'
  | 'mismatch'
  | 'replay';

/**
 * Lets in only the Help Desk, for CircleSfera's organization: the call must
 * name that organization, carry a signature of its exact bytes for the
 * route's own contract, made within five minutes of now with CircleSfera's
 * signing secret, over a nonce not already taken. Every refusal is the same 401;
 * the log says only which kind it was, never a header or the body. While
 * the signing secret is not set, the routes do not exist.
 */
@Injectable()
export class HelpdeskHostSignatureGuard implements CanActivate {
  private readonly logger = new Logger('HelpdeskHost');

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const secret = (
      this.config.get<string>('HELPDESK_HOST_SIGNING_SECRET') ?? ''
    ).trim();
    if (!secret) throw new NotFoundException();

    const contract = this.reflector.get<HostContractPath | undefined>(
      CONTRACT_KEY,
      context.getHandler(),
    );
    // A route of this controller without its contract is a mistake in the
    // code: nothing signed for it can be checked.
    if (!contract) throw new NotFoundException();

    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      rawBody?: Buffer;
    }>();
    const refuse = (kind: Refusal) => {
      this.logger.warn(`Help Desk call to ${contract} refused: ${kind}`);
      return new UnauthorizedException();
    };

    const organization =
      this.config.get<string>('HELPDESK_HOST_ORGANIZATION')?.trim() ||
      DEFAULT_HELPDESK_HOST_ORGANIZATION;
    if (req.headers[ORGANIZATION_HEADER] !== organization) {
      throw refuse('organization');
    }
    const header = req.headers[SIGNATURE_HEADER];
    if (typeof header !== 'string') throw refuse('no-signature');
    // The bytes as they arrived (common/config/body-parsers.config.ts),
    // never the parsed body written out again.
    if (!Buffer.isBuffer(req.rawBody)) throw refuse('no-body');

    const check = checkHostSignature(
      secret,
      header,
      { organization, contract, body: req.rawBody },
      Date.now() / 1000,
    );
    if (!check.ok) throw refuse(check.refusal);

    // Set only if absent: of two calls with the same nonce, sent side by
    // side or one after the other, whichever secret signed them, one is
    // taken. Two calls alike made in the same second differ by their nonce.
    let first: 'OK' | null;
    try {
      first = await this.redis.set(
        seenNonceKey(check.nonce),
        '1',
        'EX',
        SEEN_NONCE_SECONDS,
        'NX',
      );
    } catch {
      // Without the record a replay cannot be told apart: nothing is taken,
      // and the Help Desk tries again.
      this.logger.warn(
        `Help Desk call to ${contract} not checked: replay store unavailable`,
      );
      throw new ServiceUnavailableException();
    }
    if (first !== 'OK') throw refuse('replay');
    return true;
  }
}
