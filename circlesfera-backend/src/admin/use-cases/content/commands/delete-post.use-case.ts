import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { emailForProfile } from '../../../../common/auth/sign-in-lookup.js';
import { AppException } from '../../../../common/errors/app.exception.js';
import { setModerationStatus } from '../../../../common/policies/moderation-decision.js';
import { ModerationEmailsService } from '../../../../email/moderation-emails.service.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { tellAuthorOfRemoval } from '../../../utils/tell-author-of-removal.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

@Injectable()
export class DeletePostUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ModerationEmailsService)
    private readonly emailService: ModerationEmailsService,
    @Inject(LogAdminActionUseCase)
    private readonly logAdminAction: LogAdminActionUseCase,
    @Inject(NotificationsService)
    private readonly notifications: NotificationsService,
  ) {}

  async execute(
    adminId: string,
    postId: string,
    // Staff note for the author; without one the email uses the generic
    // reason in the author's language.
    reason?: string,
  ) {
    const { removedPost, author } = await this.remove(adminId, postId, reason);

    if (author) {
      await this.emailService.sendPostRemovedEmail(
        author.email,
        author.name,
        reason,
      );
    }

    return removedPost;
  }

  // Removes the post, writes it in the audit log and tells its author in
  // the app, one notice per post, each with its own way to appeal. It says
  // who the author is without emailing them: whoever removes several emails
  // each author once. The post is not deleted: it is kept, shown to nobody, for
  // the six months its author has to appeal, and erased after.
  async remove(adminId: string, postId: string, reason?: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: {
        profile: { select: { userId: true, username: true, fullName: true } },
      },
    });

    if (!post) {
      throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
    }

    const { profile: _author, ...kept } = post;
    const removed = await setModerationStatus(
      this.prisma,
      'POST',
      postId,
      'REMOVED',
      reason,
    );
    await this.logAdminAction.execute(
      adminId,
      AdminAction.DELETE_POST,
      'post',
      postId,
    );

    await tellAuthorOfRemoval((notice) => this.notifications.create(notice), {
      kind: 'POST',
      id: postId,
      authorProfileId: post.profileId,
      note: reason,
    });

    // About a Profile: to the email that Profile signs in with.
    const email = await emailForProfile(this.prisma, post.profileId);

    return {
      removedPost: { ...kept, ...removed },
      author: email
        ? { email, name: post.profile?.fullName || post.profile?.username }
        : null,
    };
  }
}
