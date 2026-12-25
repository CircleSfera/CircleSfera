import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { AdminAction, type Locale, Prisma } from '@prisma/client';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';

// How many are told at a time: those who have waited longest. The emails that
// confirm the accounts they create leave by the same way, and must not wait
// behind the whole list.
export const TOLD_AT_ONCE = 200;

// On the list, not told yet, and with no account: neither the email of one
// nor that of any of its sign-ins.
const WAITING = Prisma.sql`
  w."status" = 'VALID' AND w."toldOpenAt" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE lower(u."email") = lower(w."email"))
  AND NOT EXISTS (SELECT 1 FROM "sign_ins" s WHERE lower(s."email") = lower(w."email"))`;

/** Tells the people of the Waitlist that they can create their account. */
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

  /** Whether accounts can be created, who is still to be told, and how many
   * of them the next time tells. */
  async state() {
    const [open, waiting] = await Promise.all([this.isOpen(), this.waiting()]);
    return { open, waiting, next: Math.min(waiting, TOLD_AT_ONCE) };
  }

  /**
   * Tells the next ones, each once whoever else is telling them at the same
   * moment. One whose email cannot be queued stays to be told, and the rest
   * with them.
   */
  async tellNext(adminId: string) {
    if (!(await this.isOpen())) {
      throw new ConflictException('Registration is not open');
    }
    const next = await this.prisma.$queryRaw<
      { id: string; email: string; locale: Locale | null }[]
    >`
      SELECT w."id", w."email", w."locale"::text AS "locale"
      FROM "waitlist" w WHERE ${WAITING}
      ORDER BY w."createdAt", w."id" LIMIT ${TOLD_AT_ONCE}`;

    let told = 0;
    let failed = false;
    for (const { id, email, locale } of next) {
      // Written before it is sent: a stop in between leaves one untold, never
      // one told twice.
      const { count } = await this.prisma.waitlist.updateMany({
        where: { id, toldOpenAt: null },
        data: { toldOpenAt: new Date() },
      });
      if (count === 0) continue;
      try {
        await this.emails.failingWhenUnqueued(() =>
          this.emails.sendWaitlistOpenEmail(email, locale ?? DEFAULT_LOCALE),
        );
        told += 1;
      } catch (error) {
        this.logger.error('The opening could not be told', error);
        await this.prisma.waitlist.updateMany({
          where: { id },
          data: { toldOpenAt: null },
        });
        failed = true;
        break;
      }
    }

    if (told > 0) {
      await this.prisma.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.WAITLIST_TOLD_OPEN,
          targetType: 'waitlist',
          targetId: 'GLOBAL',
          // How many, never who.
          details: `Told: ${told}`,
        },
      });
    }
    return { told, failed, waiting: await this.waiting() };
  }
}
