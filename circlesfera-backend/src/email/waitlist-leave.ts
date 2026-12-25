import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SignedId } from './signed-id.js';

/**
 * The link that leaves the Waitlist: names the entry, never its email, since
 * addresses of pages are kept in logs.
 */
@Injectable()
export class WaitlistLeave extends SignedId {
  constructor(@Inject(ConfigService) config: ConfigService) {
    super(config.get<string>('JWT_SECRET'), 'waitlist-leave');
  }
}
