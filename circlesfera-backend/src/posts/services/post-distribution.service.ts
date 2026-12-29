import type { NotificationCreateEvent } from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  $Enums,
  ModerationStatus,
  type Prisma,
  Visibility,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { QUEUE_NAMES } from '../../common/constants/queue-policy.constants.js';
import { allowedTargets } from '../../common/policies/interaction.policy.js';
import {
  usernameIn,
  withUsernames,
} from '../../common/utils/like-filter.util.js';
import { queueJobId } from '../../common/utils/queue-job-id.util.js';
import { OutboxService } from '../../outbox/outbox.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { captionMentions } from '../caption-mentions.js';

const NotificationType = $Enums.NotificationType;

export interface DistributablePostMedia {
  url?: string | null;
  thumbnailUrl?: string | null;
}

export interface DistributablePost {
  id: string;
  profileId: string;
  visibility: Visibility;
  media?: DistributablePostMedia[];
}

export interface DistributionOptions {
  caption?: string | null;
  uniqueMentions?: string[];
  // Automatic moderation did not answer before the post was saved: its
  // check in the background keeps trying for longer, until the service is
  // back.
  moderationUnchecked?: boolean;
  // When its author invited someone to it as co-author while it waited for
  // its hour: that invitation is told now, and no later one, which told
  // itself.
  invitedAt?: string;
  // Nobody is told of it: it is not shown at the moment.
  untold?: boolean;
}

// The background check of a post published while automatic moderation did
// not answer: a minute, then doubling, twelve times (about two days in all).
export const UNCHECKED_MODERATION_RETRY = {
  attempts: 12,
  backoff: { type: 'exponential', delay: 60_000 },
} as const;

// What a post can be marked as and still be seen by others.
const SHOWN = new Set<ModerationStatus>([
  ModerationStatus.VISIBLE,
  ModerationStatus.FLAGGED,
]);

/** The job that does what follows from publishing a post. */
export const POST_PUBLISHED_JOB = 'post-published';

export interface PostPublishedJob {
  postId: string;
  moderationUnchecked: boolean;
  invitedAt?: string;
}

@Injectable()
export class PostDistributionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    @InjectQueue('ai-processing') private readonly aiQueue: Queue,
    @InjectQueue('feed-fanout') private readonly feedFanoutQueue: Queue,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Writes down, in the transaction that publishes a post, that it has to be
   * sent out: whatever fails afterwards, it is known and done later.
   */
  async recordPublished(
    tx: Prisma.TransactionClient,
    postId: string,
    {
      moderationUnchecked = false,
      wasScheduled = false,
    }: { moderationUnchecked?: boolean; wasScheduled?: boolean } = {},
  ): Promise<void> {
    // Read with its publication: whoever is invited from then on is told by
    // the invitation itself.
    const invited = wasScheduled
      ? await tx.postCollaborator.findUnique({
          where: { postId, status: 'PENDING' },
          select: { invitedAt: true },
        })
      : null;
    await this.outbox.enqueue(tx, {
      queueName: QUEUE_NAMES.POSTS_PROCESSING,
      eventName: POST_PUBLISHED_JOB,
      payload: {
        postId,
        moderationUnchecked,
        ...(invited && { invitedAt: invited.invitedAt.toISOString() }),
      } satisfies PostPublishedJob,
      options: { jobId: queueJobId(POST_PUBLISHED_JOB, postId) },
    });
  }

  /** Sends out what was written down, without waiting for the next round. */
  sendRecorded(): void {
    this.outbox.triggerImmediatePublish();
  }

  /**
   * Sends out a published post, read as it was saved: to the feeds, to those
   * it mentions and tags, and to the automatic checks.
   */
  async sendOut(
    postId: string,
    options: Pick<
      DistributionOptions,
      'moderationUnchecked' | 'invitedAt'
    > = {},
  ): Promise<void> {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        profileId: true,
        visibility: true,
        caption: true,
        deletedAt: true,
        archivedAt: true,
        moderationStatus: true,
        media: {
          orderBy: { order: 'asc' },
          select: {
            url: true,
            thumbnailUrl: true,
            media: { select: { url: true, thumbnailUrl: true } },
          },
        },
      },
    });
    if (!post) return;
    await this.dispatchPostPublished(
      {
        id: post.id,
        profileId: post.profileId,
        visibility: post.visibility,
        media: post.media.map((m) => ({
          url: m.media?.url ?? m.url,
          thumbnailUrl: m.media?.thumbnailUrl ?? m.thumbnailUrl,
        })),
      },
      {
        ...options,
        // One deleted, archived or hidden meanwhile may come back: it is
        // checked and put in the feeds, which leave out what is not shown.
        untold:
          post.deletedAt !== null ||
          post.archivedAt !== null ||
          !SHOWN.has(post.moderationStatus),
        caption: post.caption,
        uniqueMentions: captionMentions(post.caption),
      },
    );
  }

  /**
   * A post whose caption was edited is checked again, as a new one is: the
   * moderation rules and the automatic checks read the new caption.
   */
  async moderateEditedCaption(postId: string, caption: string): Promise<void> {
    await this.aiQueue.add('moderate-content', {
      targetId: postId,
      text: caption,
      targetType: 'POST',
    });
  }

  /**
   * A post whose caption was edited is embedded again from the new caption,
   * and so given its topic again; an emptied caption drops the embedding and
   * the post's topic becomes `other`.
   */
  async reembedEditedCaption(postId: string, caption: string): Promise<void> {
    await this.aiQueue.add('generate-embedding', { postId, text: caption });
  }

  /**
   * Dispatches background workflows after a post is published:
   * 1. AI embedding generation
   * 2. Background content moderation
   * 3. Alt-text generation for accessibility
   * 4. Feed fan-out distribution to followers
   * 5. Mention and tag notification events
   *
   * It may be asked again after a failure halfway: each job has an id of its
   * own, so it is not queued twice, and the notices are the last thing, sent
   * together once everything they need is known.
   */
  async dispatchPostPublished(
    post: DistributablePost,
    options: DistributionOptions = {},
  ): Promise<void> {
    const caption = options.caption || '';
    const mediaUrls =
      post.media
        ?.map((m) => m.thumbnailUrl || m.url)
        .filter((url): url is string => Boolean(url)) || [];

    const moderation = {
      targetId: post.id,
      text: caption,
      targetType: 'POST',
      mediaUrls,
    };
    const once = (job: string) => ({
      jobId: queueJobId('published', job, post.id),
    });
    // Background AI processing tasks
    await Promise.all([
      this.aiQueue.add(
        'generate-embedding',
        { postId: post.id, text: caption },
        once('generate-embedding'),
      ),
      this.aiQueue.add('moderate-content', moderation, {
        ...once('moderate-content'),
        ...(options.moderationUnchecked && UNCHECKED_MODERATION_RETRY),
      }),
      this.aiQueue.add(
        'generate-alt-text',
        { postId: post.id },
        once('generate-alt-text'),
      ),
    ]);

    // Feed fan-out distribution for visible posts
    if (
      post.visibility === Visibility.PUBLIC ||
      post.visibility === Visibility.FOLLOWERS
    ) {
      await this.feedFanoutQueue.add(
        'distribute',
        { postId: post.id, authorId: post.profileId },
        once('distribute'),
      );
    }

    if (options.untold) return;
    const notices: NotificationCreateEvent['payload'][] = [];

    // Mention notifications. A username is one name whatever its case
    // @ana reaches Ana, once however many cases it is written in.
    const mentions = options.uniqueMentions ?? [];
    if (mentions.length > 0) {
      const found = withUsernames(
        await this.prisma.profile.findMany({
          where: {
            ...usernameIn(mentions),
            id: { not: post.profileId },
          },
          select: { id: true, username: true },
        }),
        mentions,
      );
      // Only those who let the author mention them are told.
      const allowed = await allowedTargets(
        this.prisma,
        post.profileId,
        found.map((p) => p.id),
        'mention',
      );
      for (const profile of found.filter((p) => allowed.has(p.id))) {
        notices.push({
          recipientId: profile.id,
          senderId: post.profileId,
          type: NotificationType.MENTION,
          postId: post.id,
          notice: { key: 'mentioned_in_post' },
          // Tells the app it is a mention in a post, not in a comment.
          targetType: 'post',
          targetId: post.id,
        });
      }
    }

    // Tag notices. The tags kept are only those the tagged Profile allows
    // (who may tag it, blocks): a refused tag was never stored and nobody is
    // told. A tag shown on the profile says so; one waiting for approval
    // says where to approve it.
    const tags = await this.prisma.postTag.findMany({
      where: { postId: post.id, profileId: { not: post.profileId } },
      select: { profileId: true, status: true },
    });
    for (const tag of tags) {
      const pending = tag.status === 'PENDING';
      notices.push({
        recipientId: tag.profileId,
        senderId: post.profileId,
        type: NotificationType.MENTION,
        postId: post.id,
        notice: { key: pending ? 'tag_pending' : 'tagged_in_post' },
        // Tells the app which tag notice it is: the app words it.
        targetType: pending ? 'tag_pending' : 'tag',
        targetId: post.id,
      });
    }

    if (options.invitedAt) {
      const invited = await this.prisma.postCollaborator.findUnique({
        where: {
          postId: post.id,
          invitedAt: new Date(options.invitedAt),
          status: 'PENDING',
        },
        select: { profileId: true },
      });
      if (invited) {
        notices.push({
          recipientId: invited.profileId,
          senderId: post.profileId,
          type: NotificationType.COLLAB_INVITE,
          postId: post.id,
          notice: { key: 'collab_invited' },
        });
      }
    }

    for (const notice of notices) {
      this.eventEmitter.emit('notification.create', notice);
    }
  }
}
