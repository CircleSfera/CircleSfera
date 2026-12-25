import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SignedId } from './signed-id.js';

/** The unsubscribe link of a newsletter: names the account it was sent to. */
@Injectable()
export class NewsletterUnsubscribe extends SignedId {
  constructor(@Inject(ConfigService) config: ConfigService) {
    super(config.get<string>('JWT_SECRET'), 'newsletter-unsubscribe');
  }
}
