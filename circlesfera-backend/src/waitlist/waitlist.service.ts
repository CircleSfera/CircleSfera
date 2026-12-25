import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@prisma/client';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { emailEquals } from '../common/utils/like-filter.util.js';
import { EmailService } from '../email/email.service.js';
import { WaitlistInvitation } from '../email/waitlist-leave.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { STILL_WAITS } from './still-waits.js';

@Injectable()
export class WaitlistService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EmailService) private readonly emailService: EmailService,
    @Inject(WaitlistInvitation)
    private readonly invitations: WaitlistInvitation,
  ) {}

  /**
   * Puts an email on the waitlist and confirms it by email. One that is
   * already there keeps its place and is not written to again, so nobody can
   * fill a mailbox by sending the same address many times; one already told
   * that accounts could be created waits to be told again.
   */
  async join(email: string, locale: Locale = DEFAULT_LOCALE): Promise<void> {
    // One left before emails had one form may be there with its capitals.
    const there = await this.prisma.waitlist.findFirst({
      where: emailEquals(email),
      select: { id: true, email: true, toldOpenAt: true },
    });
    if (there) {
      if (there.toldOpenAt) {
        const { count: waits } = await this.prisma.waitlist.updateMany({
          where: there,
          data: { toldOpenAt: null },
        });
        // The entry changed since it was read, perhaps to another address.
        if (waits === 0) await this.join(email, locale);
      }
      return;
    }
    // Two requests at the same moment both get here: one row is written.
    const { count } = await this.prisma.waitlist.createMany({
      data: [{ email, locale }],
      skipDuplicates: true,
    });
    if (count > 0) {
      await this.emailService.sendWaitlistJoinedEmail(email, locale);
    }
  }

  /**
   * The address a personal link invites to create its account, or nothing when
   * the link is not genuine or that address is no longer waiting: it has its
   * account, left the list or was corrected.
   */
  async invitedEmail(token: unknown): Promise<string | null> {
    const emailHash = this.invitations.verify(token);
    if (!emailHash) return null;
    const [entry] = await this.prisma.$queryRaw<{ email: string }[]>`
      SELECT w."email" FROM "waitlist" w
      WHERE ${STILL_WAITS}
        AND encode(sha256(convert_to(lower(w."email"), 'UTF8')), 'hex') = ${emailHash}
      LIMIT 1`;
    return entry?.email ?? null;
  }

  /**
   * Takes off the list the address with this hash, that of a WaitlistLeave
   * link. One that is no longer there has nothing to delete.
   */
  async leave(emailHash: string): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM "waitlist"
      WHERE encode(sha256(convert_to(lower("email"), 'UTF8')), 'hex') = ${emailHash}`;
  }
}
