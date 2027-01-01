import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import {
  AdminAction,
  type Newsletter,
  NewsletterStatus,
  Prisma,
} from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { ListEmailsService } from '../email/list-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  BroadcastAudienceDto,
  BroadcastEmailDto,
  StartBroadcastDto,
} from './dto/broadcast-email.dto.js';
import {
  type NewsletterAudience,
  newsletterAudienceWhere,
} from './newsletter-audience.js';
import { NEWSLETTERS_A_DAY } from './newsletter-sender.service.js';

const AUDIT_TARGET = 'NEWSLETTER';

const audienceOf = ({
  locale,
  plan,
}: BroadcastAudienceDto): Required<NewsletterAudience> => ({
  locale: locale ?? null,
  withPlan: plan ? plan === 'paying' : null,
});

/** What narrowed a newsletter, in the words the panel has texts for. */
const audienceWords = ({
  locale,
  withPlan,
}: Pick<Newsletter, 'locale' | 'withPlan'>): string[] => [
  ...(locale ? [locale] : []),
  ...(withPlan === null ? [] : [withPlan ? 'paying' : 'free']),
];

const notFound = () =>
  AppException.NotFound(
    ErrorCode.NEWSLETTER_NOT_FOUND,
    'There is no newsletter with this id',
  );

/** What the team does with newsletters. They leave in the background. */
@Injectable()
export class AdminNewslettersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ListEmailsService) private readonly emails: ListEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
  ) {}

  /** How many people one reaches, and how many of them are sent it a day. */
  async countRecipients(audience: BroadcastAudienceDto) {
    return {
      count: await this.prisma.user.count({
        where: newsletterAudienceWhere(audienceOf(audience)),
      }),
      aDay: NEWSLETTERS_A_DAY,
    };
  }

  /** The message as written, only to the member of staff who asks. */
  async sendTest(adminId: string, dto: BroadcastEmailDto) {
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: adminId },
      select: { email: true },
    });
    if (!admin) {
      throw AppException.NotFound(
        ErrorCode.OPERATOR_NOT_FOUND,
        'Staff member not found',
      );
    }
    await this.emails.sendBroadcastEmail(
      admin.email,
      dto.subject,
      dto.title,
      dto.content,
      dto.buttonText,
      dto.buttonUrl,
    );
    return { sentTo: admin.email };
  }

  /**
   * Writes one down to be sent. The panel gives each its id: asked again for
   * the same one, when the answer was lost, it is not started twice. Nor is one
   * that says the same to the same people as one still being sent.
   */
  async start(adminId: string, dto: StartBroadcastDto) {
    if (!this.delivery.sends) {
      throw AppException.Conflict(
        ErrorCode.EMAIL_SENDING_OFF,
        'Emails are not being sent',
      );
    }
    const audience = audienceOf(dto);
    const recipients = await this.prisma.user.count({
      where: newsletterAudienceWhere(audience),
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        // One at a time: two asked for at once would not see each other.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('newsletters'))`;
        const same = await tx.newsletter.findFirst({
          where: {
            status: NewsletterStatus.SENDING,
            subject: dto.subject,
            title: dto.title,
            content: dto.content,
            buttonText: dto.buttonText ?? null,
            buttonUrl: dto.buttonUrl ?? null,
            ...audience,
          },
          select: { id: true, recipients: true },
        });
        if (same) return same;
        const newsletter = await tx.newsletter.create({
          data: {
            ...(dto.id && { id: dto.id }),
            sentById: adminId,
            subject: dto.subject,
            title: dto.title,
            content: dto.content,
            buttonText: dto.buttonText,
            buttonUrl: dto.buttonUrl,
            ...audience,
            recipients,
          },
        });
        const words = audienceWords(newsletter).join(', ');
        await tx.adminAuditLog.create({
          data: {
            adminId,
            action: AdminAction.NEWSLETTER_SENT,
            targetType: AUDIT_TARGET,
            targetId: newsletter.id,
            details: `Subject: ${dto.subject} | People: ${recipients}${words && ` | Audience: ${words}`}`,
          },
        });
        return { id: newsletter.id, recipients };
      });
    } catch (error) {
      if (
        dto.id &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const { id, recipients } =
          await this.prisma.newsletter.findUniqueOrThrow({
            where: { id: dto.id },
          });
        return { id, recipients };
      }
      throw error;
    }
  }

  /** Sends it to nobody else. What already left cannot be taken back. */
  async stop(adminId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.newsletter.updateMany({
        where: { id, status: NewsletterStatus.SENDING },
        data: {
          status: NewsletterStatus.STOPPED,
          endedAt: new Date(),
          lastUserId: null,
        },
      });
      const newsletter = await tx.newsletter.findUnique({ where: { id } });
      if (!newsletter) throw notFound();
      if (count === 0) {
        throw AppException.Conflict(
          ErrorCode.NEWSLETTER_NOT_SENDING,
          'This newsletter is not being sent',
        );
      }
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.NEWSLETTER_STOPPED,
          targetType: AUDIT_TARGET,
          targetId: id,
          details: `Subject: ${newsletter.subject} | Sent: ${newsletter.sent} of ${newsletter.recipients}`,
        },
      });
    });
    return { success: true };
  }

  /** The newsletters started so far, newest first. */
  async list(page: number, limit: number) {
    const [rows, total] = await Promise.all([
      this.prisma.newsletter.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { sentBy: { select: { displayName: true } } },
      }),
      this.prisma.newsletter.count(),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        subject: row.subject,
        status: row.status,
        recipients: row.recipients,
        sent: row.sent,
        audience: audienceWords(row),
        sentBy: row.sentBy?.displayName ?? null,
        createdAt: row.createdAt,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }
}
