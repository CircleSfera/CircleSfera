import { setTimeout } from 'node:timers/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { type Locale, Prisma } from '@prisma/client';
import type { Redis } from 'ioredis';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { ListEmailsService } from '../email/list-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { STILL_WAITS } from './still-waits.js';

// The most that are told at a time. The emails that
// confirm the accounts they create leave by the same way, and must not wait
// behind the whole list.
export const TOLD_AT_ONCE = 200;

// How many of those still waiting are told each day, on their own.
export const TOLD_A_DAY = 50;

// One run a day, whichever server starts it. It outlives the clocks of the
// servers being apart, and is gone long before the next run.
export const DAILY_RUN_MARK = 'cron:waitlist-invitations';
const DAILY_RUN_MARK_TTL_SECONDS = 12 * 60 * 60;

// How long is waited before each new try at taking back a mark: some ten
// minutes in all.
export const UNMARK_WAITS_MS = [
  1_000, 5_000, 30_000, 60_000, 120_000, 180_000, 240_000,
];

// On the list, not told yet, and with no account: neither the email of one
// nor that of any of its sign-ins.
const WAITING = Prisma.sql`
  w."toldOpenAt" IS NULL AND ${STILL_WAITS}`;

// The same, or told more than a day ago: for one who asks again.
const CAN_BE_TOLD_AGAIN = Prisma.sql`
  (w."toldOpenAt" IS NULL
    OR w."toldOpenAt" < now() AT TIME ZONE 'UTC' - interval '1 day')
  AND ${STILL_WAITS}`;

type Mark = { id: string; email: string; toldOpenAt: Date };

export type WaitlistPerson = {
  id: string;
  email: string;
  locale: Locale | null;
};

/**
 * Tells the people of the Waitlist that they can create their account, each
 * by an email with a link of their own, which works while sign-ups are closed
 * to everyone else. Who joins is told at once; whoever still waits, day by
 * day, or by the team from the panel.
 */
@Injectable()
export class WaitlistInviter {
  private readonly logger = new Logger(WaitlistInviter.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ListEmailsService) private readonly emails: ListEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(SystemSettingsService)
    private readonly settings: SystemSettingsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** Whether emails leave at all: while they do not, nobody is told. */
  get sends(): boolean {
    return this.delivery.sends;
  }

  /** Whether sign-ups are open to everyone. */
  isOpen(): Promise<boolean> {
    return this.settings.isEnabled(SYSTEM_SETTING_KEYS.REGISTRATION_OPEN);
  }

  /** How many are still to be told. */
  async waiting(): Promise<number> {
    const [{ count }] = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS "count" FROM "waitlist" w WHERE ${WAITING}`;
    return count;
  }

  /**
   * Tells one who has just asked, though they were told before, at most once
   * a day: nobody can fill a mailbox by sending its address many times. It
   * never fails: one it cannot tell stays to be told by the daily run.
   */
  async tellNow(person: WaitlistPerson): Promise<void> {
    if (!this.sends) return;
    try {
      await this.tell(person, await this.isOpen(), CAN_BE_TOLD_AGAIN);
    } catch (error) {
      this.logger.error('Someone who joined could not be told', error);
    }
  }

  /**
   * Tells as many of the next ones, those who have waited longest first, each
   * once whoever else is telling them at the same moment. It stops at one
   * who cannot be told, who stays to be told with the rest.
   */
  async tellNext(
    count: number,
    open: boolean,
  ): Promise<{ told: number; failed: boolean }> {
    let told = 0;
    // Marked as told by an email that is skipped, they would never be told.
    if (!this.sends) return { told, failed: true };
    try {
      const next = await this.prisma.$queryRaw<WaitlistPerson[]>`
        SELECT w."id", w."email", w."locale"::text AS "locale"
        FROM "waitlist" w WHERE ${WAITING}
        ORDER BY w."createdAt", w."id" LIMIT ${Math.min(count, TOLD_AT_ONCE)}`;
      for (const person of next) {
        if (await this.tell(person, open, WAITING)) told += 1;
      }
      return { told, failed: false };
    } catch (error) {
      this.logger.error(`The Waitlist: stopped after telling ${told}`, error);
      return { told, failed: true };
    }
  }

  /**
   * Those still waiting, a few each day: who joined before joining was enough
   * to be told, and whoever could not be told then. In the morning, when an
   * email is read.
   */
  @Cron('0 10 * * *', { timeZone: 'Europe/Madrid' })
  async tellDaily(): Promise<void> {
    if (!this.sends) return;
    try {
      const first = await this.redis.set(
        DAILY_RUN_MARK,
        '1',
        'EX',
        DAILY_RUN_MARK_TTL_SECONDS,
        'NX',
      );
      if (first !== 'OK') return;
      const { told } = await this.tellNext(TOLD_A_DAY, await this.isOpen());
      if (told > 0) this.logger.log(`The Waitlist: ${told} told today.`);
    } catch (error) {
      this.logger.error('The Waitlist could not be told today', error);
    }
  }

  /**
   * Takes back the mark of one whose email could not be queued, and no later
   * one, which is of an email that left. When the database is down too, it is
   * tried again for some minutes, with nobody waiting: whoever keeps the mark
   * would not be told by any later run.
   */
  private async unmark(mark: Mark, tries = 0): Promise<void> {
    try {
      await this.prisma.waitlist.updateMany({
        where: mark,
        data: { toldOpenAt: null },
      });
    } catch (error) {
      if (tries === UNMARK_WAITS_MS.length) {
        this.logger.error(
          `The Waitlist: ${mark.id} is marked as told and was not`,
          error,
        );
        return;
      }
      void setTimeout(UNMARK_WAITS_MS[tries], undefined, { ref: false }).then(
        () => this.unmark(mark, tries + 1),
      );
    }
  }

  /**
   * Whether this one was written to. It fails when the email cannot be
   * queued, and leaves them to be told.
   */
  private async tell(
    { id, email, locale }: WaitlistPerson,
    open: boolean,
    when: Prisma.Sql,
  ): Promise<boolean> {
    // Written before it is sent: a stop in between leaves one marked and
    // not written to, never one told twice. Both at once would not do: the
    // queue may keep an email for longer than the database waits. One who since it was read
    // changed address, signed up or was told is not written to.
    const [marked] = await this.prisma.$queryRaw<{ toldOpenAt: Date }[]>`
      UPDATE "waitlist" w
      SET "toldOpenAt" = now() AT TIME ZONE 'UTC',
          "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE w."id" = ${id} AND w."email" = ${email} AND ${when}
      RETURNING w."toldOpenAt"`;
    if (!marked) return false;
    try {
      await this.delivery.failingWhenUnqueued(() =>
        this.emails.sendWaitlistOpenEmail(
          email,
          locale ?? DEFAULT_LOCALE,
          !open,
        ),
      );
    } catch (error) {
      await this.unmark({ id, email, toldOpenAt: marked.toldOpenAt });
      throw error;
    }
    return true;
  }
}
