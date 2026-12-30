import { Inject, Injectable } from '@nestjs/common';
import { $Enums, Prisma } from '@prisma/client';
import { containsIgnoringCase } from '../../../../common/utils/like-filter.util.js';
import {
  FIRST_PROFILE_ORDER,
  toAdminUser,
  withPrimaryProfile,
} from '../../../../common/utils/user-profile-shape.util.js';
import { HelpdeskDataPort } from '../../../../helpdesk/helpdesk-data.port.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import {
  computeMttr,
  REPORT_MTTR_SAMPLE_LIMIT,
  REPORT_MTTR_WINDOW_DAYS,
} from '../../../utils/report-mttr.util.js';

@Injectable()
export class GetContentQuery {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(HelpdeskDataPort) private readonly helpdeskData: HelpdeskDataPort,
  ) {}

  async getHashtags(page = 1, limit = 20, search?: string, hiddenOnly = false) {
    const where: Prisma.HashtagWhereInput = {
      ...(search && {
        tag: containsIgnoringCase(search),
      }),
      ...(hiddenOnly && { isHidden: true }),
    };

    const [data, total] = await Promise.all([
      this.prisma.hashtag.findMany({
        where,
        orderBy: { postCount: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.hashtag.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getComments(
    page = 1,
    limit = 10,
    search?: string,
    userId?: string,
    moderationStatus?: string,
  ) {
    const where: Prisma.CommentWhereInput = {};
    if (search?.trim()) {
      where.content = containsIgnoringCase(search.trim());
    }
    if (userId) {
      where.profile = { userId };
    }
    if (
      moderationStatus &&
      ['VISIBLE', 'FLAGGED', 'HIDDEN', 'REMOVED'].includes(moderationStatus)
    ) {
      where.moderationStatus = moderationStatus as $Enums.ModerationStatus;
    }

    const [comments, total] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          profile: {
            select: { username: true, avatar: true },
          },
          post: { select: { id: true, caption: true } },
        },
      }),
      this.prisma.comment.count({ where }),
    ]);

    const data = comments.map(({ profile, ...rest }) => ({
      ...rest,
      profile,
      user: toAdminUser(profile),
    }));

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getStories(
    page = 1,
    limit = 10,
    filters?: {
      moderationStatus?: string;
      expired?: string;
      userId?: string;
      search?: string;
    },
  ) {
    const where: Prisma.StoryWhereInput = {};
    if (filters?.userId) {
      where.profile = { userId: filters.userId };
    }
    // A story has no text of its own: it is found by who published it and
    // by the place it names.
    const search = filters?.search?.trim();
    if (search) {
      const contains = containsIgnoringCase(search);
      where.OR = [
        { profile: { username: contains } },
        { profile: { fullName: contains } },
        { location: contains },
      ];
    }
    if (
      filters?.moderationStatus &&
      ['VISIBLE', 'FLAGGED', 'HIDDEN', 'REMOVED'].includes(
        filters.moderationStatus,
      )
    ) {
      where.moderationStatus =
        filters.moderationStatus as $Enums.ModerationStatus;
    }
    if (filters?.expired === 'true') {
      where.expiresAt = { lt: new Date() };
    } else if (filters?.expired === 'false') {
      where.expiresAt = { gte: new Date() };
    }

    const [stories, total] = await Promise.all([
      this.prisma.story.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          profile: {
            select: { username: true, avatar: true },
          },
          _count: { select: { views: true, reactions: true } },
        },
      }),
      this.prisma.story.count({ where }),
    ]);

    const data = stories.map(({ profile, ...rest }) => ({
      ...rest,
      profile,
      user: toAdminUser(profile),
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getTrustQueue() {
    const take = 10;
    const mttrSince = new Date(
      Date.now() - REPORT_MTTR_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );
    const [
      reports,
      appeals,
      openTickets,
      reportCount,
      appealCount,
      resolvedReportsForMttr,
      resolvedAppealsForMttr,
      resolvedTicketsForMttr,
    ] = await Promise.all([
      this.prisma.report.findMany({
        where: { status: { in: ['PENDING', 'REVIEWING'] } },
        orderBy: { createdAt: 'desc' },
        take,
        include: {
          reporter: {
            select: {
              username: true,
            },
          },
          assignedAdmin: {
            select: {
              id: true,
              email: true,
              displayName: true,
            },
          },
        },
      }),
      this.prisma.appeal.findMany({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
        take,
        include: {
          user: {
            select: {
              email: true,
              profiles: {
                orderBy: FIRST_PROFILE_ORDER,
                select: { username: true },
              },
            },
          },
        },
      }),
      this.helpdeskData.openTickets(take),
      this.prisma.report.count({
        where: { status: { in: ['PENDING', 'REVIEWING'] } },
      }),
      this.prisma.appeal.count({ where: { status: 'PENDING' } }),
      this.prisma.report.findMany({
        where: {
          resolvedAt: { not: null, gte: mttrSince },
        },
        orderBy: { resolvedAt: 'desc' },
        take: REPORT_MTTR_SAMPLE_LIMIT,
        select: { createdAt: true, resolvedAt: true },
      }),
      // Only those somebody decided: one withdrawn closes by itself.
      this.prisma.appeal.findMany({
        where: {
          status: { in: ['APPROVED', 'REJECTED'] },
          resolvedAt: { not: null, gte: mttrSince },
        },
        orderBy: { resolvedAt: 'desc' },
        take: REPORT_MTTR_SAMPLE_LIMIT,
        select: { createdAt: true, resolvedAt: true },
      }),
      this.helpdeskData.resolutionTimesSince(
        mttrSince,
        REPORT_MTTR_SAMPLE_LIMIT,
      ),
    ]);

    return {
      reports: reports.map((report) => ({
        ...report,
        reporter: report.reporter ? toAdminUser(report.reporter) : null,
      })),
      appeals: appeals.map((appeal) => ({
        ...appeal,
        user: appeal.user ? withPrimaryProfile(appeal.user) : null,
      })),
      tickets: openTickets.tickets,
      counts: {
        reports: reportCount,
        appeals: appealCount,
        tickets: openTickets.total,
        // Profiles the spam and bot detector sent for review.
        riskCases: await this.prisma.riskCase.count({
          where: { status: 'OPEN' },
        }),
      },
      reportMttr: computeMttr(resolvedReportsForMttr),
      appealMttr: computeMttr(resolvedAppealsForMttr),
      ticketMttr: computeMttr(resolvedTicketsForMttr),
    };
  }

  async exportPostsCSV() {
    const posts = await this.prisma.post.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        profile: {
          select: { username: true },
        },
        _count: { select: { likes: true, comments: true } },
      },
    });

    const header = 'ID,Author,Type,Caption,Likes,Comments,Created';
    const rows = posts.map((p) =>
      [
        p.id,
        p.profile?.username || '',
        p.type,
        `"${(p.caption || '').replace(/"/g, '""').replace(/\n/g, ' ')}"`,
        p._count.likes,
        p._count.comments,
        p.createdAt.toISOString(),
      ].join(','),
    );

    return [header, ...rows].join('\n');
  }
}
