import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@prisma/client';
import type { Redis } from 'ioredis';
import { toSupportedLocale } from '../common/constants/locale.constants.js';
import { withTimeout } from '../common/media/ffmpeg-runner.js';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import type { SignInChange } from '../email/email-templates.js';
import { countTry } from './count-try.js';

/** How many notices of one kind a sign-in is sent in a window. */
export const NOTICES_PER_WINDOW = 10;
/** How long the window lasts, from the first of them. */
export const NOTICES_WINDOW_SECONDS = 24 * 60 * 60;
/** How long Redis is waited for: one that does not answer is as one down. */
export const NOTICES_ANSWER_LIMIT_MS = 1000;

/** The sign-in told, at its own email, which may not be the account's. */
interface SignInTold {
  id: string;
  email: string;
}

/**
 * The emails that tell a person that someone came in from a new device, or
 * that a way to sign in was changed. What they tell is done either way: a
 * notice that fails undoes nothing.
 *
 * Whoever has an account can cause them without end, and they leave with the
 * emails of everybody else: past a number of the same kind in a day no more
 * are sent. When they cannot be counted they are sent all the same: not to be
 * told is worse than to be told too often.
 */
@Injectable()
export class SignInNotices {
  private readonly logger = new Logger(SignInNotices.name);

  constructor(
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** Someone came in with it from a device the account had not been used from. */
  async tellNewDevice(
    signIn: SignInTold,
    locale: Locale | undefined,
    userAgent: string | null | undefined,
  ): Promise<void> {
    const at = new Date();
    await this.tell('newDevice', signIn, () =>
      this.emailService.sendNewSignInEmail(
        signIn.email,
        toSupportedLocale(locale),
        { userAgent, at },
      ),
    );
  }

  /**
   * Its second step was turned on or off, a passkey was added to it, or the
   * Profile of `username` signs in with another one.
   */
  async tellChanged(
    signIn: SignInTold,
    locale: Locale | undefined,
    change: SignInChange,
    username?: string,
  ): Promise<void> {
    await this.tell(change, signIn, () =>
      this.emailService.sendSignInChangedEmail(
        signIn.email,
        toSupportedLocale(locale),
        change,
        username,
      ),
    );
  }

  private async tell(
    kind: SignInChange | 'newDevice',
    signIn: SignInTold,
    send: () => Promise<void>,
  ): Promise<void> {
    if ((await this.count(kind, signIn.id)) > NOTICES_PER_WINDOW) {
      this.logger.warn(
        `Notice ${kind} for sign-in ${signIn.id} was not sent: too many`,
      );
      return;
    }
    try {
      // Without Redis the queue of emails waits for it a few minutes, and the
      // email leaves if it is back by then: nobody waits for that here.
      await withTimeout(NOTICES_ANSWER_LIMIT_MS, 'no answer', send);
    } catch (error: unknown) {
      this.logger.error(
        `Notice ${kind} for sign-in ${signIn.id} may not have been sent: ${this.nameOf(error)}`,
      );
    }
  }

  private async count(kind: string, signInId: string): Promise<number> {
    try {
      return await withTimeout(NOTICES_ANSWER_LIMIT_MS, 'no answer', () =>
        countTry(
          this.redis,
          `sign-in-notices:${kind}:${signInId}`,
          NOTICES_WINDOW_SECONDS,
        ),
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Notice ${kind} for sign-in ${signInId} was not counted: ${this.nameOf(error)}`,
      );
      return 0;
    }
  }

  // Named, never its message: it may hold the address.
  private nameOf(error: unknown): string {
    return error instanceof Error ? error.name : 'unknown error';
  }
}
