import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { AdminAction, type Locale, Prisma } from '@prisma/client';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { STILL_WAITS } from '../waitlist/still-waits.js';

// The most that are told at a time. The emails that
// confirm the accounts they create leave by the same way, and must not wait
// behind the whole list.
export const TOLD_AT_ONCE = 200;

// On the list, not told yet, and with no account: neither the email of one
// nor that of any of its sign-ins.
const WAITING = Prisma.sql`
  w."toldOpenAt" IS NULL AND ${STILL_WAITS}`;

/**
 * Tells the people of the Waitlist that they can create their account. While
 * sign-ups are closed they come in first, each with a link of their own.
 */
@Injectable()
export class WaitlistOpeningService {
  private readonly logger = new Logger(WaitlistOpeningService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(SystemSettingsService)
    private readonly settings: SystemSettingsService,
  ) {}

  private isOpen(): Promise<boolean> {
    return this.settings.isEnabled(SYSTEM_SETTING_KEYS.REGISTRATION_OPEN);
  }

  private async waiting(): Promise<number> {
    const [{ count }] = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS "count" FROM "waitlist" w WHERE ${WAITING}`;
    return count;
  }

  /** Whether sign-ups are open to everyone, and who is still to be told. */
  async state() {
    const [open, waiting] = await Promise.all([this.isOpen(), this.waiting()]);
    return { open, waiting };
  }

  /**
   * Tells as many of the next ones, each once whoever else is telling them at
   * the same moment. One whose email cannot be queued stays to be told, and
   * the rest with them.
   */
  async tellNext(adminId: string, count: number) {
    // Marked as told by an email that is skipped, they would never be told.
    if (!this.emails.sends) {
      throw new ConflictException('Emails are not being sent');
    }
    const open = await this.isOpen();
    const next = await this.prisma.$queryRaw<
      { id: string; email: string; locale: Locale | null }[]
    >`
      SELECT w."id", w."email", w."locale"::text AS "locale"
      FROM "waitlist" w WHERE ${WAITING}
      ORDER BY w."createdAt", w."id" LIMIT ${Math.min(count, TOLD_AT_ONCE)}`;

    let told = 0;
    let failed = false;
    try {
      for (const { id, email, locale } of next) {
        // Written before it is sent: a stop in between leaves one marked and
        // not written to, never one told twice. One who since it was read
        // changed address, signed up or was told is not written to.
        const [marked] = await this.prisma.$queryRaw<{ toldOpenAt: Date }[]>`
          UPDATE "waitlist" w
          SET "toldOpenAt" = now() AT TIME ZONE 'UTC',
              "updatedAt" = now() AT TIME ZONE 'UTC'
          WHERE w."id" = ${id} AND w."email" = ${email} AND ${WAITING}
          RETURNING w."toldOpenAt"`;
        if (!marked) continue;
        try {
          await this.emails.failingWhenUnqueued(() =>
            this.emails.sendWaitlistOpenEmail(
              email,
              locale ?? DEFAULT_LOCALE,
              !open,
            ),
          );
          told += 1;
        } catch (error) {
          this.logger.error('The opening could not be told', error);
          failed = true;
          // Only the mark made here: a later one is of an email that left.
          await this.prisma.waitlist.updateMany({
            where: { id, email, toldOpenAt: marked.toldOpenAt },
            data: { toldOpenAt: null },
          });
          break;
        }
      }
    } finally {
      // Whatever stopped it, those already written to are recorded.
      if (told > 0) await this.record(adminId, told, open);
    }
    return { told, failed, waiting: await this.waiting() };
  }

  // A record that cannot be written does not make it look as if nobody had
  // been told: pressed again, it would write to the next ones.
  private async record(
    adminId: string,
    told: number,
    open: boolean,
  ): Promise<void> {
    try {
      await this.prisma.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.WAITLIST_TOLD_OPEN,
          targetType: 'waitlist',
          targetId: 'GLOBAL',
          // How many, never who.
          details: `${open ? 'Told' : 'Invited'}: ${told}`,
        },
      });
    } catch (error) {
      this.logger.error(`Not in the audit log: ${told} told`, error);
    }
  }
}
