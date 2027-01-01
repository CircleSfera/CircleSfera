import { Injectable } from '@nestjs/common';
import { ReportStatus, Visibility } from '@prisma/client';
import { type StoryAudience } from '../common/policies/story-access.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type StaffArea } from './file-access.js';

// What staff see of a file to do their work: what is held for them, what is
// reported and, of stories, those published for everyone.
@Injectable()
export class MediaStaffAccess {
  constructor(private readonly prisma: PrismaService) {}

  // Hidden by moderation, or flagged for staff to look at: those who moderate
  // content see it whoever it is for, or they could not decide on it.
  async isHeldForStaff(
    content: { moderationStatus?: string | null },
    isStaff: (what: StaffArea) => Promise<boolean>,
  ): Promise<boolean> {
    return (
      (content.moderationStatus === 'HIDDEN' ||
        content.moderationStatus === 'FLAGGED') &&
      (await isStaff('content'))
    );
  }

  // Whether the viewer is staff with an open report of the post to judge, or
  // of the live it was shared from.
  async isReportedToStaff(
    targetType: 'POST' | 'STORY' | 'COMMENT',
    targetId: string,
    isStaff: (what: StaffArea) => Promise<boolean>,
  ): Promise<boolean> {
    const open = {
      status: { in: [ReportStatus.PENDING, ReportStatus.REVIEWING] },
    };
    if (await isStaff('content')) {
      const report = await this.prisma.report.findFirst({
        where: { targetType, targetId, ...open },
        select: { id: true },
      });
      if (report) return true;
    }
    if (targetType !== 'POST' || !(await isStaff('live'))) return false;
    const live = await this.prisma.liveStream.findUnique({
      where: { postId: targetId },
      select: { id: true },
    });
    if (!live) return false;
    const report = await this.prisma.report.findFirst({
      where: { targetType: 'LIVE', targetId: live.id, ...open },
      select: { id: true },
    });
    return !!report;
  }

  // A published story staff who moderate content may see: one for everyone,
  // one held for them, or one reported.
  async isStoryForStaff(
    story: StoryAudience,
    isStaff: (what: StaffArea) => Promise<boolean>,
  ): Promise<boolean> {
    if (story.scheduledStatus === 'SCHEDULED' || !(await isStaff('content'))) {
      return false;
    }
    const forEveryone =
      !story.isCloseFriendsOnly &&
      story.profile?.privacyLevel !== Visibility.PRIVATE;
    return (
      forEveryone ||
      (await this.isHeldForStaff(story, isStaff)) ||
      this.isReportedToStaff('STORY', story.id, isStaff)
    );
  }
}
