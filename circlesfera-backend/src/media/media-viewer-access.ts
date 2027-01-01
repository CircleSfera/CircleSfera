import { Injectable } from '@nestjs/common';
import { FollowStatus, Visibility } from '@prisma/client';
import { isBlockedEitherWay } from '../common/policies/block.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type MemberFileArea } from '../team/member-files.js';
import {
  type CommentAccess,
  isKeptBack,
  type MessageAccess,
  type PostLikeAccess,
} from './file-access.js';

// Whether who asks may see what a file belongs to: a post, a comment, a
// conversation.
@Injectable()
export class MediaViewerAccess {
  constructor(private readonly prisma: PrismaService) {}

  async checkPostAccess(
    post: PostLikeAccess,
    viewerUserId: string | null,
    viewerProfileId: string | null,
  ): Promise<boolean> {
    // One hidden by moderation is its author's only.
    const isAuthor = !!viewerProfileId && post.profileId === viewerProfileId;
    if (post.moderationStatus === 'HIDDEN' && !isAuthor) {
      return false;
    }

    // Nor is anything of someone's shown across a block.
    if (
      viewerProfileId &&
      !isAuthor &&
      (await isBlockedEitherWay(this.prisma, viewerProfileId, post.profileId))
    ) {
      return false;
    }

    // A post of a private account is its followers' only, whatever the
    // post's own audience, as the post itself is (assertCanAccessPost).
    const privateAccount = post.profile?.privacyLevel === Visibility.PRIVATE;
    if (post.visibility === Visibility.PUBLIC && !privateAccount) {
      return true;
    }

    if (!viewerUserId || !viewerProfileId) {
      return false;
    }

    if (isAuthor) {
      return true;
    }

    const follows = () =>
      this.prisma.follow
        .findFirst({
          where: {
            followerId: viewerProfileId,
            followingId: post.profileId,
            status: FollowStatus.ACCEPTED,
          },
          select: { id: true },
        })
        .then((follow) => !!follow);
    if (privateAccount && !(await follows())) {
      return false;
    }
    if (post.visibility === Visibility.PUBLIC) {
      return true;
    }

    if (post.visibility === Visibility.FOLLOWERS) {
      const follow = await this.prisma.follow.findFirst({
        where: {
          followerId: viewerProfileId,
          followingId: post.profileId,
          status: FollowStatus.ACCEPTED,
        },
        select: { id: true },
      });
      return !!follow;
    }

    // Its author only, as its page.
    return false;
  }

  // What a comment is for a team member: hidden by moderation, kept back by
  // the author of the post, or shown to all. A reply is as the comment it
  // answers.
  areaOf(
    comment: CommentAccess & { parent?: CommentAccess | null },
  ): MemberFileArea {
    const both = [comment, comment.parent];
    if (both.some((one) => one?.moderationStatus === 'HIDDEN')) {
      return 'authorOnly';
    }
    return both.some(isKeptBack) ? 'heldComments' : 'shown';
  }

  // One hidden by moderation, or a reply under one, is its writer's only. One
  // the post's author keeps back (their hidden words, a restricted Profile) is
  // its writer's and theirs, as a reply under one is.
  isCommentShownTo(
    comment: CommentAccess & {
      parent?: CommentAccess | null;
      post: PostLikeAccess;
    },
    viewerProfileId: string | null,
  ): boolean {
    const { parent, post } = comment;
    if (viewerProfileId && comment.profileId === viewerProfileId) return true;
    if (
      comment.moderationStatus === 'HIDDEN' ||
      parent?.moderationStatus === 'HIDDEN'
    ) {
      return false;
    }
    if (!isKeptBack(comment) && !isKeptBack(parent)) return true;
    if (!viewerProfileId) return false;
    return (
      post.profileId === viewerProfileId ||
      (!isKeptBack(comment) && parent?.profileId === viewerProfileId)
    );
  }

  // A member of the conversation who has not deleted it for themselves:
  // leaving or being removed deletes the membership.
  async isMember(
    conversationId: string,
    viewerProfileId: string | null,
  ): Promise<boolean> {
    if (!viewerProfileId) {
      return false;
    }
    const participant = await this.prisma.participant.findFirst({
      where: { conversationId, profileId: viewerProfileId, deletedAt: null },
      select: { id: true },
    });
    return !!participant;
  }

  async checkMessageAccess(
    message: MessageAccess,
    viewerProfileId: string | null,
  ): Promise<boolean> {
    if (!(await this.isMember(message.conversationId, viewerProfileId))) {
      return false;
    }

    return true;
  }
}
