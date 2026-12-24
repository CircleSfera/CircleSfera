import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@prisma/client';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class WaitlistService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EmailService) private readonly emailService: EmailService,
  ) {}

  /**
   * Puts an email on the waitlist and confirms it by email. One that is
   * already there stays as it was and is not written to again, so nobody can
   * fill a mailbox by sending the same address many times.
   */
  async join(email: string, locale: Locale = DEFAULT_LOCALE): Promise<void> {
    const { count } = await this.prisma.waitlist.createMany({
      data: [{ email, locale }],
      skipDuplicates: true,
    });
    if (count > 0) {
      await this.emailService.sendWaitlistJoinedEmail(email, locale);
    }
  }
}
