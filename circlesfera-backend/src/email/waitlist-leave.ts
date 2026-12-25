import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeEmail } from '../common/utils/email.util.js';
import { SignedId } from './signed-id.js';

/**
 * The link that leaves the Waitlist. It names the address it was sent to, not
 * the entry: whoever left and joined again leaves with any of their emails,
 * and a link sent to a mistyped address does nothing to the corrected one. By
 * its hash, never as it is, since addresses of pages are kept in logs.
 */
@Injectable()
export class WaitlistLeave extends SignedId {
  constructor(@Inject(ConfigService) config: ConfigService) {
    super(config.get<string>('JWT_SECRET'), 'waitlist-leave');
  }

  tokenForEmail(email: string): string {
    return this.tokenFor(
      createHash('sha256').update(normalizeEmail(email)).digest('hex'),
    );
  }
}
