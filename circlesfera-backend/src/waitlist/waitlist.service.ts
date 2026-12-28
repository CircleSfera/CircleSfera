import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@prisma/client';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { emailEquals } from '../common/utils/like-filter.util.js';
import { WaitlistInvitation } from '../email/waitlist-leave.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { HAS_NO_ACCOUNT, STILL_WAITS } from './still-waits.js';
import type { WaitlistPerson } from './waitlist-inviter.service.js';

@Injectable()
export class WaitlistService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WaitlistInvitation)
    private readonly invitations: WaitlistInvitation,
  ) {}

  /**
   * Puts an email on the Waitlist, and says who is to be sent the invitation,
   * in the language to write in. One that is already there keeps its place
   * and its language.
   */
  async join(
    email: string,
    locale: Locale = DEFAULT_LOCALE,
  ): Promise<WaitlistPerson | null> {
    const there = () =>
      this.prisma.waitlist.findFirst({
        // One left before emails had one form may be there with its capitals.
        where: emailEquals(email),
        select: { id: true, email: true, locale: true },
      });
    let person = await there();
    if (person) {
      // Written down as registered with no account to their name, they wait.
      await this.prisma.$executeRaw`
        UPDATE "waitlist" w
        SET "status" = 'VALID', "updatedAt" = now() AT TIME ZONE 'UTC'
        WHERE w."id" = ${person.id} AND w."status" <> 'VALID'
          AND ${HAS_NO_ACCOUNT}`;
    } else {
      // Two requests at the same moment both get here: one row is written.
      await this.prisma.waitlist.createMany({
        data: [{ email, locale }],
        skipDuplicates: true,
      });
      person = await there();
    }
    return person && { ...person, locale: person.locale ?? locale };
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
