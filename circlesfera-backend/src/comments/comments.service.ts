import {
  COMMENT_PINS_MAX,
  ErrorCode,
  extractMentionNames,
  MENTION_LIMIT_COMMENT,
  type NotificationCreateEvent,
} from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { $Enums, type Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { AppException } from '../common/errors/app.exception.js';
import { isBlockedEitherWay } from '../common/policies/block.policy.js';
import { allowedTargets } from '../common/policies/interaction.policy.js';
import { assertCanAccessPost } from '../common/policies/post-access.policy.js';
import {
  isRemoved,
  SHOWN_COMMENT_STATUSES,
} from '../common/policies/removed-content.policy.js';
import { restricts } from '../common/policies/restrict.policy.js';
import { viewerAudienceWhere } from '../common/policies/test-account.policy.js';
import { usernameIn, withUsernames } from '../common/utils/like-filter.util.js';
import {
  buildMediaCreateInput,
  buildVoiceMediaCreateInput,
  resolveMediaFields,
} from '../common/utils/media-lifecycle.util.js';
import { HiddenWordsService } from '../hidden-words/hidden-words.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActionLimitsService } from '../trust/action-limits.service.js';

const NotificationType = $Enums.NotificationType;

import {
  createPaginatedResult,
  type PaginationDto,
} from '../common/dto/pagination.dto.js';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetBeforeDesc,
} from '../common/pagination/keyset.util.js';
import { commentFiles } from '../uploads/comment-files.js';
import {
  DELETION_TRANSACTION,
  StoredFilesService,
} from '../uploads/services/stored-files.service.js';
import { CreateCommentDto } from './dto/create-comment.dto.js';
import { UpdateCommentDto } from './dto/update-comment.dto.js';

// The most hidden comments of one post listed at once for its author.
const HIDDEN_COMMENTS_PAGE = 100;

// Service for creating, listing, and deleting comments on posts.
// Supports threaded replies (parentId), media attachments, and @mention notifications.
@Injectable()
export class CommentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    @InjectQueue('ai-processing') private readonly aiQueue: Queue,
    @InjectQueue('analytics-processing') private readonly analyticsQueue: Queue,
    @Inject(ActionLimitsService)
    private readonly actionLimits: ActionLimitsService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
    @Inject(HiddenWordsService)
    private readonly hiddenWords: HiddenWordsService,
  ) {}

  // Create a comment on a post. Sends notifications to the post owner, mentioned users,
  // And (if a reply) the parent comment author.
  // Param postId: The post to comment on
  // Param profileId: The commenting user's ID
  // Param dto: Comment data (content, optional parentId, url, mediaType)
  // Throws NotFoundException if the post does not exist
  async create(postId: string, profileId: string, dto: CreateCommentDto) {
    // Commenting requires the same access as viewing.
    const post = await assertCanAccessPost(this.prisma, postId, profileId);

    if (post.turnOffComments) {
      throw AppException.Forbidden(
        ErrorCode.COMMENTS_TURNED_OFF,
        'Comments are disabled for this post',
      );
    }

    // Only the sending Profile's own stored files can be attached.
    await this.storedFiles.assertOwnedBy(profileId, [dto.url, dto.voiceUrl]);

    // Per-Profile comment caps (spam protection).
    await this.actionLimits.consume(profileId, 'comment');

    // A comment with one of the author's hidden words is shown only to
    // whoever wrote it, and tells nobody else anything.
    const hiddenByWords =
      profileId !== post.profileId &&
      (await this.hiddenWords.hides(post.profileId, dto.content));
    // A comment by a Profile the post's author restricts waits for the
    // author's approval, seen only by whoever wrote it. Nobody is told.
    const awaitingApproval = await restricts(
      this.prisma,
      post.profileId,
      profileId,
    );

    // Media rows are created separately (not via a nested `media: { create
    // }`) because mixing raw FK scalars (postId, profileId, ...) with a
    // nested relation create isn't a valid Prisma input shape. Wrapped in a
    // transaction so a failure partway through can't leave an orphaned
    // Media row with no owning comment.
    const createdComment = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        // A video whose stream is already made is published with it.
        const stream = dto.url
          ? (await this.storedFiles.streamsOf(tx, [dto.url])).get(dto.url)
          : undefined;
        const media = dto.url
          ? await tx.media.create({
              data: buildMediaCreateInput({
                type: dto.mediaType || 'image',
                url: dto.url,
                ...stream,
              }),
            })
          : null;
        const voiceMedia = dto.voiceUrl
          ? await tx.media.create({
              data: buildVoiceMediaCreateInput(dto.voiceUrl),
            })
          : null;

        return tx.comment.create({
          data: {
            postId,
            profileId,
            content: dto.content,
            hiddenByWords,
            awaitingApproval,
            url: dto.url,
            ...stream,
            mediaType: dto.mediaType,
            mediaId: media?.id,
            voiceUrl: dto.voiceUrl,
            voiceDuration: dto.voiceDuration,
            voiceMediaId: voiceMedia?.id,
            voiceWaveform: dto.voiceWaveform
              ? JSON.parse(JSON.stringify(dto.voiceWaveform))
              : undefined,
          },
          include: {
            profile: {
              select: {
                id: true,
                username: true,
                avatar: true,
                fullName: true,
                verificationLevel: true,
                accountType: true,
              },
            },
            media: true,
            voiceMedia: true,
          },
        });
      },
    );
    // Spots the same comment pasted again and again (keyed hash only).
    void this.actionLimits.recordText(profileId, dto.content ?? '');

    const { voiceMedia, ...commentWithoutVoiceMedia } = createdComment;
    const comment = {
      ...resolveMediaFields(commentWithoutVoiceMedia),
      voiceUrl: voiceMedia?.url ?? createdComment.voiceUrl,
    };

    // Moderate content in the background
    if (dto.content) {
      await this.aiQueue.add('moderate-content', {
        targetId: comment.id,
        targetType: 'COMMENT',
        text: dto.content,
      });
    }

    if (hiddenByWords || awaitingApproval) {
      await this.analyticsQueue.add('update-performance-score', { postId });
      return comment;
    }

    // Create notification for post owner
    if (post.profileId !== profileId) {
      this.eventEmitter.emit('notification.create', {
        recipientId: post.profileId,
        senderId: profileId,
        type: 'COMMENT',
        notice: { key: 'post_commented' },
        postId: post.id,
      } satisfies NotificationCreateEvent['payload']);
    }

    // Mentions, by the shared rule. A username is one name whatever its case
    // @ana reaches Ana, once however many cases it is written in.
    // Only the first MENTION_LIMIT_COMMENT names are looked up and told.
    if (dto.content) {
      const uniqueMentions = extractMentionNames(
        dto.content,
        MENTION_LIMIT_COMMENT,
      );
      if (uniqueMentions.length > 0) {
        // Not the writer, nor the post's owner, told above already.
        const found = withUsernames(
          await this.prisma.profile.findMany({
            where: {
              ...usernameIn(uniqueMentions),
              id: { notIn: [profileId, post.profileId] },
            },
            select: { id: true, username: true },
          }),
          uniqueMentions,
        );
        // Only those who let this Profile mention them are told.
        const allowed = await allowedTargets(
          this.prisma,
          profileId,
          found.map((p) => p.id),
          'mention',
        );
        const profiles = found.filter((p) => allowed.has(p.id));

        await Promise.all(
          profiles.map((profile) =>
            this.eventEmitter.emit('notification.create', {
              recipientId: profile.id,
              senderId: profileId,
              type: NotificationType.MENTION,
              notice: { key: 'mentioned_in_comment' },
              postId: post.id,
            } satisfies NotificationCreateEvent['payload']),
          ),
        );
      }
    }

    // Create notification for parent comment owner (if reply)
    if (dto.parentId) {
      const parentComment = await this.prisma.comment.findUnique({
        where: { id: dto.parentId },
      });

      if (parentComment && parentComment.profileId !== profileId) {
        // Only notify if not already notified by mention or post owner check
        // Simplicity: just notify. Users might get 2 notifications if they are also mentioned.
        // That is acceptable for now.
        this.eventEmitter.emit('notification.create', {
          recipientId: parentComment.profileId,
          senderId: profileId,
          type: 'COMMENT',
          notice: { key: 'comment_replied' },
          postId: post.id,
        } satisfies NotificationCreateEvent['payload']);
      }
    }

    // Trigger score recalculation
    await this.analyticsQueue.add('update-performance-score', { postId });

    return comment;
  }

  // Retrieve top-level comments for a post with nested replies, paginated.
  // Param postId: The post ID
  // Param pagination: Page and limit parameters
  // Param currentProfileId: The viewer's Profile, for access and isLiked
  // Lists top-level comments on a post, newest first. Supports two modes:
  //  - `pagination.cursor` set: keyset pagination, stable under concurrent
  //    inserts (a comment posted ahead of the cursor never shifts an
  //    already-fetched page) — the resolution path for high-traffic/viral
  //    threads.
  //  - no cursor: the original page/skip path, kept for backward
  //    compatibility with existing callers that jump to an arbitrary page
  //    number. `nextCursor` is populated either way so a caller can switch
  //    to cursor-based continuation from any page onward.
  async findByPost(
    postId: string,
    pagination: PaginationDto,
    currentProfileId: string,
  ) {
    const post = await assertCanAccessPost(
      this.prisma,
      postId,
      currentProfileId,
    );

    const { page = 1, limit = 10, cursor } = pagination;

    if (post.turnOffComments && currentProfileId !== post.profileId) {
      return {
        data: [],
        meta: {
          page,
          limit,
          total: 0,
          totalPages: 0,
          nextCursor: null,
          hasMore: false,
        },
      };
    }

    const likeInclude = {
      where: { profileId: currentProfileId },
      take: 1,
      select: { id: true, profileId: true },
    };

    const profileSelect = {
      id: true,
      username: true,
      avatar: true,
      fullName: true,
      verificationLevel: true,
      accountType: true,
    } as const;

    // Comments by the other audience are left out, replies included.
    const audience = await viewerAudienceWhere(this.prisma, currentProfileId);
    const shown = SHOWN_COMMENT_STATUSES;
    // A comment hidden by the author's words, or waiting for the author's
    // approval, is shown only to its writer.
    const shownToAll = { hiddenByWords: false, awaitingApproval: false };
    const notHidden = { OR: [shownToAll, { profileId: currentProfileId }] };
    const shownTopLevel = {
      postId,
      parentId: null,
      profile: audience,
      moderationStatus: shown,
      AND: [notHidden],
    };
    // Pinned comments are shown first, on the first page only, and are not
    // repeated among the others.
    const baseWhere = { ...shownTopLevel, pinnedAt: null };
    // The count counts what the list shows: the shown comments and the shown
    // replies under them, of the viewer's audience.
    const countWhere = {
      postId,
      profile: audience,
      moderationStatus: shown,
      AND: [notHidden],
      OR: [
        { parentId: null },
        {
          parent: {
            parentId: null,
            moderationStatus: shown,
            profile: audience,
            AND: [notHidden],
          },
        },
      ],
    };
    const include = {
      profile: { select: profileSelect },
      likes: likeInclude,
      media: true,
      voiceMedia: true,
      _count: { select: { likes: true } },
      // Replies are shown as the comments they answer are.
      replies: {
        where: { profile: audience, moderationStatus: shown, AND: [notHidden] },
        orderBy: { createdAt: 'asc' as const },
        include: {
          profile: { select: profileSelect },
          likes: likeInclude,
          media: true,
          voiceMedia: true,
          _count: { select: { likes: true } },
        },
      },
    };

    // Written against `any` rather than the generic resolveMediaFields
    // utility: recursing over `replies` needs a concrete, non-generic
    // signature, and a resolveMediaFields<T> call with an `any`-shaped
    // argument here infers T as the bare constraint instead of preserving
    // the real shape, silently dropping every other field.
    const resolveComment = (c: any): any => {
      const { media, voiceMedia, ...rest } = c;
      const resolved = {
        ...rest,
        url: media?.url ?? c.url,
        standardUrl: media?.standardUrl ?? c.standardUrl ?? null,
        thumbnailUrl: media?.thumbnailUrl ?? c.thumbnailUrl ?? null,
        status: media?.status ?? 'READY',
        voiceUrl: voiceMedia?.url ?? c.voiceUrl,
      };
      if (Array.isArray(c.replies)) {
        resolved.replies = c.replies.map(resolveComment);
      }
      return resolved;
    };

    const pinned =
      cursor || page > 1
        ? []
        : await this.prisma.comment.findMany({
            where: { ...shownTopLevel, pinnedAt: { not: null } },
            // Every shown pin, with no limit here: a pin that moderation
            // shows again can make one more than COMMENT_PINS_MAX, and a
            // pinned comment is never listed below.
            orderBy: { pinnedAt: 'asc' },
            include,
          });

    if (cursor) {
      const decoded = decodeKeysetCursor(cursor);
      const cursorWhere = decoded ? keysetBeforeDesc(decoded) : {};

      const [comments, total] = await Promise.all([
        this.prisma.comment.findMany({
          where: { ...baseWhere, ...cursorWhere },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          include,
        }),
        this.prisma.comment.count({ where: countWhere }),
      ]);

      const hasMore = comments.length > limit;
      const pageRows = hasMore ? comments.slice(0, limit) : comments;
      const last = pageRows[pageRows.length - 1];
      const nextCursor = hasMore && last ? encodeKeysetCursor(last) : undefined;

      return createPaginatedResult(
        pageRows.map(resolveComment),
        total,
        0,
        limit,
        nextCursor,
      );
    }

    const skip = (page - 1) * limit;
    const [comments, total] = await Promise.all([
      this.prisma.comment.findMany({
        where: baseWhere,
        skip,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include,
      }),
      this.prisma.comment.count({ where: countWhere }),
    ]);

    const last = comments[comments.length - 1];
    const nextCursor =
      comments.length === limit && last ? encodeKeysetCursor(last) : undefined;

    return createPaginatedResult(
      [...pinned, ...comments].map(resolveComment),
      total,
      page,
      limit,
      nextCursor,
    );
  }

  // Pin a comment of one's own post, so it is shown first. Only a comment
  // (not a reply) that is shown can be pinned, and a post has at most
  // COMMENT_PINS_MAX. Pinning one already pinned changes nothing.
  async pin(postId: string, commentId: string, profileId: string) {
    const comment = await this.ownPostComment(postId, commentId, profileId);
    if (comment.pinnedAt) return { id: comment.id, pinnedAt: comment.pinnedAt };

    return this.prisma.$transaction(async (tx) => {
      // The post is locked so two pins at once cannot pass the limit.
      await tx.$queryRaw`SELECT id FROM "posts" WHERE id = ${postId} FOR UPDATE`;
      // Only the pins anyone can see count: one moderation took down frees
      // its place.
      const pins = await tx.comment.count({
        where: {
          postId,
          parentId: null,
          pinnedAt: { not: null },
          moderationStatus: SHOWN_COMMENT_STATUSES,
          // Nor does one edited since to carry a hidden word: nobody else
          // sees it.
          hiddenByWords: false,
          awaitingApproval: false,
        },
      });
      if (pins >= COMMENT_PINS_MAX) {
        throw AppException.Conflict(
          ErrorCode.COMMENT_PINS_FULL,
          `A post has at most ${COMMENT_PINS_MAX} pinned comments`,
        );
      }
      return tx.comment.update({
        where: { id: commentId },
        data: { pinnedAt: new Date() },
        select: { id: true, pinnedAt: true },
      });
    });
  }

  // Unpin a comment of one's own post. Unpinning one not pinned changes
  // nothing.
  async unpin(postId: string, commentId: string, profileId: string) {
    await this.ownPostComment(postId, commentId, profileId);
    return this.prisma.comment.update({
      where: { id: commentId },
      data: { pinnedAt: null },
      select: { id: true, pinnedAt: true },
    });
  }

  // The comments of one's own post hidden by one's hidden words, or waiting
  // for approval because their writer is restricted, newest first, so the
  // author can look at them and show one. Each says why with its flags.
  async hiddenByWordsOf(postId: string, profileId: string) {
    await this.assertPostAuthor(postId, profileId);
    const data = await this.prisma.comment.findMany({
      where: {
        postId,
        OR: [{ hiddenByWords: true }, { awaitingApproval: true }],
        moderationStatus: SHOWN_COMMENT_STATUSES,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HIDDEN_COMMENTS_PAGE,
      include: {
        profile: {
          select: {
            id: true,
            username: true,
            avatar: true,
            fullName: true,
            verificationLevel: true,
            accountType: true,
          },
        },
      },
    });
    return { data };
  }

  // Shows to everyone a comment of one's own post that one's hidden words
  // had hidden, or approves one by a restricted Profile.
  async showHidden(postId: string, commentId: string, profileId: string) {
    await this.assertPostAuthor(postId, profileId);
    const shownNow = await this.prisma.comment.updateMany({
      where: {
        id: commentId,
        postId,
        OR: [{ hiddenByWords: true }, { awaitingApproval: true }],
      },
      data: { hiddenByWords: false, awaitingApproval: false },
    });
    if (shownNow.count === 0) {
      throw AppException.NotFound(
        ErrorCode.COMMENT_NOT_FOUND,
        'Comment not found',
      );
    }
    return { id: commentId, hiddenByWords: false, awaitingApproval: false };
  }

  private async assertPostAuthor(postId: string, profileId: string) {
    const post = await assertCanAccessPost(this.prisma, postId, profileId);
    if (post.profileId !== profileId) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'Only the author of the post can do this',
      );
    }
    return post;
  }

  // A shown comment (not a reply) of a post of this Profile; anything else
  // answers as missing, and someone else's post as forbidden.
  private async ownPostComment(
    postId: string,
    commentId: string,
    profileId: string,
  ) {
    await this.assertPostAuthor(postId, profileId);
    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        postId: true,
        parentId: true,
        pinnedAt: true,
        moderationStatus: true,
        hiddenByWords: true,
        awaitingApproval: true,
      },
    });
    if (
      !comment ||
      comment.postId !== postId ||
      comment.parentId !== null ||
      comment.hiddenByWords ||
      comment.awaitingApproval ||
      !(SHOWN_COMMENT_STATUSES.in as string[]).includes(
        comment.moderationStatus,
      )
    ) {
      throw AppException.NotFound(
        ErrorCode.COMMENT_NOT_FOUND,
        'Comment not found',
      );
    }
    return comment;
  }

  // Delete a comment. Ownership is enforced by OwnershipGuard at the controller level.
  async remove(id: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id },
    });

    if (!comment) {
      throw AppException.NotFound(
        ErrorCode.COMMENT_NOT_FOUND,
        'Comment not found',
      );
    }

    // Its replies go with it. The files of all of them are kept 30 days,
    // readable by their owner only, then erased, and are settled with the
    // deletion: if that fails, the comment stays, so its files are never
    // left public.
    await this.prisma.$transaction(async (tx) => {
      const files = await commentFiles(tx, { id });
      await tx.comment.delete({ where: { id } });
      await this.storedFiles.release('', files, tx);
    }, DELETION_TRANSACTION);

    // Trigger score recalculation
    await this.analyticsQueue.add('update-performance-score', {
      postId: comment.postId,
    });
  }

  // Update a comment on a post (author only, any time).
  // Param postId: The post to which the comment belongs
  // Param id: The comment ID
  // Param profileId: The authenticated author profile ID
  // Param dto: UpdateCommentDto containing updated content
  async update(
    postId: string,
    id: string,
    profileId: string,
    dto: UpdateCommentDto,
  ) {
    const post = await assertCanAccessPost(this.prisma, postId, profileId);

    const comment = await this.prisma.comment.findUnique({
      where: { id },
      include: {
        profile: {
          select: {
            id: true,
            username: true,
            avatar: true,
            fullName: true,
            verificationLevel: true,
            accountType: true,
          },
        },
        media: true,
        voiceMedia: true,
      },
    });

    // A comment removed by moderation is kept for six months, out of its
    // author's reach.
    if (!comment || comment.postId !== postId || isRemoved(comment)) {
      throw AppException.NotFound(
        ErrorCode.COMMENT_NOT_FOUND,
        'Comment not found',
      );
    }

    if (comment.profileId !== profileId) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'You cannot edit this comment',
      );
    }

    // An edited comment is checked again against the author's hidden words.
    const hiddenByWords =
      dto.content !== undefined && profileId !== post.profileId
        ? await this.hiddenWords.hides(post.profileId, dto.content)
        : undefined;

    const updatedComment = await this.prisma.comment.update({
      where: { id },
      data: {
        content: dto.content,
        isEdited: true,
        hiddenByWords,
      },
      include: {
        profile: {
          select: {
            id: true,
            username: true,
            avatar: true,
            fullName: true,
            verificationLevel: true,
            accountType: true,
          },
        },
        media: true,
        voiceMedia: true,
      },
    });

    const { voiceMedia, ...commentWithoutVoiceMedia } = updatedComment;
    const result = {
      ...resolveMediaFields(commentWithoutVoiceMedia),
      voiceUrl: voiceMedia?.url ?? updatedComment.voiceUrl,
    };

    // Re-run moderation on edited text in background
    if (dto.content) {
      await this.aiQueue.add('moderate-content', {
        targetId: id,
        targetType: 'COMMENT',
        text: dto.content,
      });
    }

    // Handle mentions in edited comment. One still waiting for approval, or
    // hidden by words, tells nobody.
    if (dto.content && !hiddenByWords && !comment.awaitingApproval) {
      const uniqueMentions = extractMentionNames(
        dto.content,
        MENTION_LIMIT_COMMENT,
      );
      if (uniqueMentions.length > 0) {
        // Whatever the case each is written in, each Profile once.
        const found = withUsernames(
          await this.prisma.profile.findMany({
            where: {
              ...usernameIn(uniqueMentions),
              id: { notIn: [profileId, post.profileId] },
            },
            select: { id: true, username: true },
          }),
          uniqueMentions,
        );
        const allowed = await allowedTargets(
          this.prisma,
          profileId,
          found.map((p) => p.id),
          'mention',
        );
        const profiles = found.filter((p) => allowed.has(p.id));

        await Promise.all(
          profiles.map(async (p) => {
            const blocked = await isBlockedEitherWay(
              this.prisma,
              profileId,
              p.id,
            );
            if (!blocked) {
              this.eventEmitter.emit('notification.create', {
                recipientId: p.id,
                senderId: profileId,
                type: NotificationType.MENTION,
                notice: { key: 'mentioned_in_comment' },
                postId,
              } satisfies NotificationCreateEvent['payload']);
            }
          }),
        );
      }
    }

    return result;
  }

  // Like a comment
  async likeComment(commentId: string, profileId: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
      include: { profile: true },
    });
    if (!comment || isRemoved(comment)) {
      throw AppException.NotFound(
        ErrorCode.COMMENT_NOT_FOUND,
        'Comment not found',
      );
    }
    await assertCanAccessPost(this.prisma, comment.postId, profileId);
    if (await isBlockedEitherWay(this.prisma, profileId, comment.profileId)) {
      throw AppException.NotFound(
        ErrorCode.COMMENT_NOT_FOUND,
        'Comment not found',
      );
    }

    const existingLike = await this.prisma.commentLike.findUnique({
      where: { commentId_profileId: { commentId, profileId } },
    });

    if (!existingLike) {
      await this.prisma.commentLike.create({
        data: { commentId, profileId },
      });

      if (comment.profileId !== profileId) {
        this.eventEmitter.emit('notification.create', {
          recipientId: comment.profileId,
          senderId: profileId,
          type: NotificationType.COMMENT_LIKE,
          notice: { key: 'comment_liked' },
          postId: comment.postId,
        } satisfies NotificationCreateEvent['payload']);
      }
    }
  }

  // Unlike a comment
  async unlikeComment(commentId: string, profileId: string) {
    const existingLike = await this.prisma.commentLike.findUnique({
      where: { commentId_profileId: { commentId, profileId } },
    });

    if (existingLike) {
      await this.prisma.commentLike.delete({
        where: { id: existingLike.id },
      });
    }
  }
}
