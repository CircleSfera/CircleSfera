import { ErrorCode, PROFILE_PINS_MAX } from '@circlesfera/shared';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { type Prisma, Visibility } from '@prisma/client';
import { tellAuthorOfRemoval } from '../admin/utils/tell-author-of-removal.js';
import { reviewAdsOfPost } from '../common/ads/ad-review.js';
import { AppException } from '../common/errors/app.exception.js';
import { setModerationStatus } from '../common/policies/moderation-decision.js';
import { SHOWN_COMMENTS_COUNT } from '../common/policies/removed-content.policy.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';
import { resolveMediaFields } from '../common/utils/media-lifecycle.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  DELETION_TRANSACTION,
  StoredFilesService,
} from '../uploads/services/stored-files.service.js';
import { UpdatePostDto } from './dto/update-post.dto.js';
import { countProfilePins } from './profile-pins.js';
import { FrameCoverService } from './services/frame-cover.service.js';
import { PostDistributionService } from './services/post-distribution.service.js';

// Changing a post that is out: its text, cover and audience, its place at the top
// of the profile, and its removal by its author or by staff.
@Injectable()
export class PostEditingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PostDistributionService)
    private readonly postDistributionService: PostDistributionService,
    @Inject(FrameCoverService) private readonly frameCover: FrameCoverService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
  ) {}

  // Update a post's caption and media. Only the author can update.
  // Param id: The post ID
  // Param profileId: The requesting user's ID (must be the author)
  // Param dto: Updated post data
  // Throws NotFoundException if post not found
  // Throws ForbiddenException if user is not the author
  async update(id: string, dto: UpdatePostDto) {
    // The OwnershipGuard ensures the post exists and belongs to the user

    // A post with a collaborator, invited or accepted, stays public: its
    // collaborator's followers were shown it as such.
    if (dto.visibility !== undefined && dto.visibility !== Visibility.PUBLIC) {
      const collaborator = await this.prisma.postCollaborator.findUnique({
        where: { postId: id },
        select: { postId: true },
      });
      if (collaborator) {
        throw AppException.BadRequest(
          ErrorCode.COLLAB_REQUIRES_PUBLIC,
          'A post with a collaborator stays public',
        );
      }
    }

    // A new caption or cover is checked again before the post is sold or
    // tipped again: until then it is off sale.
    const recheck =
      dto.caption !== undefined ||
      dto.coverTimeMs !== undefined ||
      dto.coverImageUrl !== undefined;
    const newCover =
      dto.coverTimeMs !== undefined || dto.coverImageUrl !== undefined;
    const change = {
      where: { id },
      data: {
        caption: dto.caption,
        visibility: dto.visibility as Visibility,
        turnOffComments: dto.turnOffComments,
        hideLikes: dto.hideLikes,
        ...(recheck ? { moderationPassedAt: null } : {}),
      },
      include: {
        profile: { select: PUBLIC_PROFILE_SELECT },
        _count: {
          select: {
            likes: true,
            comments: SHOWN_COMMENTS_COUNT,
          },
        },
        media: { include: { media: true } },
      },
    } satisfies Prisma.PostUpdateArgs;
    // An ad that shows it is reviewed again with its new content, or the
    // post does not change. The cover is chosen first: a post with no cover
    // to choose is refused before its caption changes.
    let makeCover: (() => void) | undefined;
    const { coverTimeMs, coverImageUrl } = dto;
    if (coverImageUrl !== undefined) {
      await this.frameCover.assertImageFor(id, coverImageUrl);
    }
    const post = recheck
      ? await this.prisma.$transaction(async (tx) => {
          // Held, so the caption it is compared with is the one it replaces,
          // also when two changes arrive at once.
          await tx.$queryRaw`SELECT id FROM "posts" WHERE id = ${id} FOR NO KEY UPDATE`;
          if (coverTimeMs !== undefined) {
            makeCover = await this.frameCover.choose(id, coverTimeMs, tx);
          }
          if (coverImageUrl !== undefined) {
            await this.frameCover.chooseImage(id, coverImageUrl, tx);
          }
          const before = await tx.post.findUnique({
            where: { id },
            select: { caption: true },
          });
          // A topic is that of its words: it goes with them, and is given
          // again once the new ones are read.
          const newWords =
            dto.caption !== undefined &&
            (dto.caption ?? '') !== (before?.caption ?? '');
          const changed = await tx.post.update({
            ...change,
            data: { ...change.data, ...(newWords ? { topic: null } : {}) },
          });
          if (newCover || changed.caption !== before?.caption) {
            await reviewAdsOfPost(tx, id);
          }
          return changed;
        })
      : await this.prisma.post.update(change);
    // The change is written: each of these is tried though another fails, and
    // the first failure is told.
    const caption = post.caption ?? '';
    const { postDistributionService } = this;
    const asked = await Promise.allSettled([
      makeCover?.(),
      // A changed caption or cover is checked again, as a new post is.
      recheck && postDistributionService.moderateEditedCaption(id, caption),
      // A new caption is embedded again, and so its topic given again.
      dto.caption !== undefined &&
        postDistributionService.reembedEditedCaption(id, caption),
    ]);
    const failed = asked.find((one) => one.status === 'rejected');
    if (failed) throw failed.reason;
    return { ...post, media: post.media.map(resolveMediaFields) };
  }

  // Pin a post or Frame to the top of its author's profile. Ownership is
  // checked by OwnershipGuard. A Profile pins at most PROFILE_PINS_MAX of the
  // posts it shows, counting those it pinned as collaborator; pinning one
  // already pinned changes nothing.
  async pinToProfile(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const post = await tx.post.findUnique({
        where: { id },
        select: {
          id: true,
          profileId: true,
          pinnedToProfileAt: true,
          deletedAt: true,
          archivedAt: true,
          moderationStatus: true,
        },
      });
      if (!post || post.deletedAt || post.archivedAt) {
        throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
      }
      if (post.pinnedToProfileAt) {
        return { id, pinnedToProfileAt: post.pinnedToProfileAt };
      }
      // The Profile is locked so two pins at once cannot pass the limit.
      await tx.$queryRaw`SELECT id FROM "profiles" WHERE id = ${post.profileId} FOR UPDATE`;
      const pins = await countProfilePins(tx, post.profileId);
      if (pins >= PROFILE_PINS_MAX) {
        throw AppException.Conflict(
          ErrorCode.PROFILE_PINS_FULL,
          `A Profile pins at most ${PROFILE_PINS_MAX} posts`,
        );
      }
      return tx.post.update({
        where: { id },
        data: { pinnedToProfileAt: new Date() },
        select: { id: true, pinnedToProfileAt: true },
      });
    });
  }

  // Unpin a post or Frame from its author's profile.
  async unpinFromProfile(id: string) {
    return this.prisma.post.update({
      where: { id },
      data: { pinnedToProfileAt: null },
      select: { id: true, pinnedToProfileAt: true },
    });
  }

  // Delete a post (a frame too) into its author's Recently deleted: it is
  // shown to nobody else from now on, and its author can restore it for 30
  // days, as it was, with its likes and comments; then it is erased. The
  // author's files of it are marked detached with it, readable by them only:
  // both happen, or neither. Ownership is checked by OwnershipGuard.
  // Throws NotFoundException if the post is not found or already deleted.
  async remove(id: string) {
    await this.prisma.$transaction(async (tx) => {
      // Locked first: a restore or a second delete waits for this one.
      const held = await tx.$queryRaw<
        Array<{ profileId: string; deletedAt: Date | null }>
      >`SELECT "profileId", "deletedAt" FROM "posts" WHERE id = ${id} FOR UPDATE`;
      const post = held[0];
      if (!post || post.deletedAt) {
        throw new NotFoundException('Post not found');
      }
      await tx.post.update({
        where: { id },
        data: { deletedAt: new Date() },
        select: { id: true },
      });
      const media = await tx.postMedia.findMany({
        where: { postId: id },
        select: { url: true, standardUrl: true, thumbnailUrl: true },
      });
      await this.storedFiles.detachDeleted(
        post.profileId,
        media.flatMap((m) => [m.url, m.standardUrl, m.thumbnailUrl]),
        tx,
      );
    }, DELETION_TRANSACTION);
  }

  // Staff removal of a post (bypasses ownership check). The post is not
  // deleted: it is kept with its files, shown to nobody, its author
  // included, for the six months its author has to appeal, and erased after.
  // The author is told in the app, with a way to appeal.
  // Throws NotFoundException if post not found
  async adminRemove(id: string) {
    const post = await this.prisma.post.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    const removed = await setModerationStatus(
      this.prisma,
      'POST',
      id,
      'REMOVED',
    );
    await tellAuthorOfRemoval(
      (notice) => this.eventEmitter.emit('notification.create', notice),
      { kind: 'POST', id, authorProfileId: removed.profileId },
    );
  }
}
