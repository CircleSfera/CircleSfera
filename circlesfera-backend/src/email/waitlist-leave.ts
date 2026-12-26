import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeEmail } from '../common/utils/email.util.js';
import { SignedId } from './signed-id.js';

/**
 * A link in an email to the Waitlist. It names the address it was sent to, not
 * the entry: whoever left and joined again uses any of their emails, and a link
 * sent to a mistyped address does nothing to the corrected one. By its hash,
 * never as it is, since addresses of pages are kept in logs.
 */
abstract class WaitlistLink extends SignedId {
  tokenForEmail(email: string): string {
    return this.tokenFor(
      createHash('sha256').update(normalizeEmail(email)).digest('hex'),
    );
  }
}

/** The link that leaves the Waitlist. */
@Injectable()
export class WaitlistLeave extends WaitlistLink {
  constructor(@Inject(ConfigService) config: ConfigService) {
    super(config.get<string>('JWT_SECRET'), 'waitlist-leave');
  }
}

/**
 * The link that creates an account while sign-ups are closed to everyone else:
 * one, with the address it was sent to, while that address is on the Waitlist.
 */
@Injectable()
export class WaitlistInvitation extends WaitlistLink {
  constructor(@Inject(ConfigService) config: ConfigService) {
    super(config.get<string>('JWT_SECRET'), 'waitlist-invitation');
  }
}
