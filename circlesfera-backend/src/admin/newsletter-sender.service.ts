import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { type Newsletter, NewsletterStatus, Prisma } from '@prisma/client';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { ListEmailsService } from '../email/list-emails.service.js';
import {
  NEWSLETTER_TIME_ZONE,
  NEWSLETTERS_FROM,
  NEWSLETTERS_UNTIL,
} from '../email/newsletter-hours.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { newsletterAudienceWhere } from './newsletter-audience.js';

// The most that are queued in a day, all newsletters together. The provider
// sends so many emails a day: the rest are for the ones people wait for, such
// as those that confirm an account or change a password. Copies that had to
// wait may leave together with those of the day after, never more than two
// runs of them.
export const NEWSLETTERS_A_DAY = 150;

// The most that leave in one run, so that those others never wait behind.
export const NEWSLETTERS_AT_ONCE = 50;

/** The day it is where the emails leave from, as a date column keeps it. */
export function newsletterDay(now = new Date()): Date {
  return new Date(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: NEWSLETTER_TIME_ZONE,
    }).format(now),
  );
}

type Next = {
  newsletter: Newsletter;
  person: { id: string; email: string };
  day: Date;
};

/**
 * Sends the newsletters the team started, some each day and by day, the
 * oldest first. Each one keeps who it was last sent to: a stop of the server
 * goes on from there.
 */
@Injectable()
export class NewsletterSender {
  private readonly logger = new Logger(NewsletterSender.name);
  private isRunning = false;
  private hasSaidItWaits = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ListEmailsService) private readonly emails: ListEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
  ) {}

  @Cron(`* ${NEWSLETTERS_FROM}-${NEWSLETTERS_UNTIL - 1} * * *`, {
    timeZone: NEWSLETTER_TIME_ZONE,
  })
  async sendSome(): Promise<void> {
    // Counted as sent by an email that is skipped, they would never get it.
    if (!this.delivery.sends) return;
    // The queue may keep an email for minutes before it refuses it. Another run
    // would meanwhile take the next ones, and only the last of all could be
    // put back.
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      // The provider may have no sends left: those that wait would leave
      // together with the ones of the day after, and take its whole allowance.
      const waiting = await this.delivery.waitingEmails();
      if (waiting >= NEWSLETTERS_AT_ONCE) {
        await this.sayItWaits(waiting);
        return;
      }
      this.hasSaidItWaits = false;
      for (let count = 0; count < NEWSLETTERS_AT_ONCE; count += 1) {
        const next = await this.takeNext(waiting === 0 && count === 0);
        if (!next) return;
        await this.send(next);
      }
    } catch (error) {
      this.logger.error('The newsletter stopped until the next run', error);
    } finally {
      this.isRunning = false;
    }
  }

  /** Once for each wait, and only when there is a newsletter to wait. */
  private async sayItWaits(waiting: number): Promise<void> {
    if (this.hasSaidItWaits) return;
    const newsletter = await this.prisma.newsletter.findFirst({
      where: { status: NewsletterStatus.SENDING },
      select: { id: true },
    });
    if (!newsletter) return;
    this.hasSaidItWaits = true;
    this.logger.warn(
      `The newsletter waits: ${waiting} emails are still to leave`,
    );
  }

  /**
   * The next person, already counted as sent to: a stop in between leaves one
   * without it, never one with two. The newsletter is held meanwhile, so that
   * two servers take different people. With nobody left, it ends once every
   * email has left the queue, and the next one goes on meanwhile: until then it
   * can still be stopped.
   */
  private takeNext(haveAllLeft: boolean): Promise<Next | null> {
    return this.prisma.$transaction(async (tx) => {
      const withNobodyLeft: string[] = [];
      for (;;) {
        const others = withNobodyLeft.length
          ? Prisma.sql`AND "id" NOT IN (${Prisma.join(withNobodyLeft)})`
          : Prisma.empty;
        const [held] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "newsletters"
          WHERE "status" = 'SENDING' ${others}
          ORDER BY "createdAt", "id" LIMIT 1 FOR UPDATE`;
        if (!held) return null;

        const newsletter = await tx.newsletter.findUniqueOrThrow({
          where: { id: held.id },
        });
        const person = await tx.user.findFirst({
          where: {
            ...newsletterAudienceWhere(newsletter),
            // Who joined later was not counted, and has not missed anything.
            createdAt: { lte: newsletter.createdAt },
            ...(newsletter.lastUserId && {
              id: { gt: newsletter.lastUserId },
            }),
          },
          select: { id: true, email: true },
          orderBy: { id: 'asc' },
        });
        if (!person) {
          withNobodyLeft.push(newsletter.id);
          if (!haveAllLeft) continue;
          await tx.newsletter.update({
            where: { id: newsletter.id },
            // Who was last says nothing any more, and is a person.
            data: {
              status: NewsletterStatus.SENT,
              endedAt: new Date(),
              lastUserId: null,
            },
          });
          continue;
        }

        const day = newsletterDay();
        const { _sum } = await tx.newsletter.aggregate({
          where: { sentOn: day },
          _sum: { sentThatDay: true },
        });
        if ((_sum.sentThatDay ?? 0) >= NEWSLETTERS_A_DAY) return null;

        const isSameDay = newsletter.sentOn?.getTime() === day.getTime();
        await tx.newsletter.update({
          where: { id: newsletter.id },
          data: {
            lastUserId: person.id,
            sent: { increment: 1 },
            sentOn: day,
            sentThatDay: isSameDay ? { increment: 1 } : 1,
          },
        });
        return { newsletter, person, day };
      }
    });
  }

  /** Fails when the email cannot be queued, and leaves them to be next. */
  private async send({ newsletter, person, day }: Next): Promise<void> {
    try {
      await this.delivery.failingWhenUnqueued(() =>
        this.emails.sendBroadcastEmail(
          person.email,
          newsletter.subject,
          newsletter.title,
          newsletter.content,
          newsletter.buttonText ?? undefined,
          newsletter.buttonUrl ?? undefined,
          { newsletterId: newsletter.id, userId: person.id },
        ),
      );
    } catch (error) {
      // Only while nobody was taken after them: going back would then send it
      // twice to that one.
      await this.prisma.newsletter.updateMany({
        where: { id: newsletter.id, lastUserId: person.id, sentOn: day },
        data: {
          lastUserId: newsletter.lastUserId,
          sent: { decrement: 1 },
          sentThatDay: { decrement: 1 },
        },
      });
      throw error;
    }
  }
}
