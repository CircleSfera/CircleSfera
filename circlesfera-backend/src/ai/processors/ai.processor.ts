import type { NotificationCreateEvent } from '@circlesfera/shared';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ModerationStatus, NotificationType } from '@prisma/client';
import { type Job, UnrecoverableError } from 'bullmq';
import {
  getWorkerOptions,
  QUEUE_NAMES,
} from '../../common/constants/queue-policy.constants.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AIService, classifyOpenAIError } from '../ai.service.js';
import { PostTopicsService } from '../post-topics/post-topics.service.js';

// The recurring sweep that gives a topic to the posts with none yet.
export const ASSIGN_POST_TOPICS_JOB = 'assign-post-topics';

// How a report filed by a moderation rule starts.
const RULE_REPORT_PREFIX = '[Moderation rule]:';

// Whether a text holds a rule's word or phrase as whole words, in any case
// and with accents as written: "spam" matches "Spam!" but not "spammer".
// Any run of spaces or line breaks in the text counts as one space.
export function ruleMatches(text: string, keyword: string): boolean {
  const escaped = keyword
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
    'iu',
  ).test(text);
}

@Processor(
  QUEUE_NAMES.AI_PROCESSING,
  getWorkerOptions(QUEUE_NAMES.AI_PROCESSING),
)
export class AIProcessor extends WorkerHost {
  private readonly logger = new Logger(AIProcessor.name);

  constructor(
    @Inject(AIService) private readonly aiService: AIService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(PostTopicsService) private readonly postTopics: PostTopicsService,
  ) {
    super();
  }

  // Classifies an OpenAI failure and either rethrows it unchanged (transient
  // -- BullMQ retries with backoff) or wraps it in UnrecoverableError
  // (permanent 4xx -- retrying would burn the queue's remaining attempts on
  // a request that will fail identically every time).
  private rethrowClassified(error: unknown, context: string): never {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (classifyOpenAIError(error) === 'permanent') {
      this.logger.warn(
        `${context}: permanent OpenAI failure, not retrying: ${message}`,
      );
      throw new UnrecoverableError(`${context}: ${message}`);
    }
    throw error;
  }

  async process(job: Job<any, any, string>): Promise<any> {
    switch (job.name) {
      case 'generate-embedding':
        return this.handleGenerateEmbedding(
          job as Job<{ postId: string; text: string }, any, string>,
        );
      case ASSIGN_POST_TOPICS_JOB:
        return this.handleAssignPostTopics();
      case 'generate-profile-embedding':
        return this.handleGenerateProfileEmbedding(
          job as Job<{ profileId: string; text: string }, any, string>,
        );
      case 'moderate-content':
        return this.handleModerateContent(
          job as Job<
            {
              targetId: string;
              text: string;
              targetType: 'POST' | 'STORY' | 'COMMENT';
            },
            any,
            string
          >,
        );
      case 'generate-alt-text':
        return this.handleGenerateAltText(
          job as Job<{ postId: string }, any, string>,
        );
      case 'transcribe-edit-clip':
        return this.handleTranscribeEditClip(
          job as Job<
            {
              userId: string;
              editId: string;
              clipId: string;
              mediaUrl: string;
            },
            any,
            string
          >,
        );
      default:
        throw new UnrecoverableError(
          `Unknown job name in ai queue: ${job.name}`,
        );
    }
  }

  private async handleTranscribeEditClip(
    job: Job<
      {
        userId: string;
        editId: string;
        clipId: string;
        mediaUrl: string;
      },
      any,
      string
    >,
  ) {
    const { mediaUrl } = job.data ?? {};
    if (!mediaUrl) {
      throw new UnrecoverableError('Missing mediaUrl for transcribe-edit-clip');
    }
    this.logger.log(`Transcribing edit clip job ${job.id}`);
    try {
      const segments = await this.aiService.transcribeAudio(mediaUrl);
      return { segments };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Transcription failed for job ${job.id}: ${message}`);
      this.rethrowClassified(error, `Transcription failed for job ${job.id}`);
    }
  }

  private async handleGenerateAltText(
    job: Job<{ postId: string }, any, string>,
  ) {
    const { postId } = job.data ?? {};
    if (!postId) {
      throw new UnrecoverableError('Missing postId for generate-alt-text');
    }
    this.logger.log(`Processing alt-text for post: ${postId}`);

    try {
      const post = await this.prisma.post.findUnique({
        where: { id: postId },
        include: { media: true },
      });

      if (!post) {
        throw new UnrecoverableError(`Post not found for alt-text: ${postId}`);
      }
      if (post.media.length === 0) return;

      for (const media of post.media) {
        if (media.type === 'image' && !media.altText) {
          const altText = await this.aiService.generateAltText(
            media.standardUrl || media.url,
          );
          await this.prisma.postMedia.update({
            where: { id: media.id },
            data: { altText },
          });
        }
      }

      this.logger.log(`Successfully generated alt-text for post: ${postId}`);
    } catch (error: unknown) {
      if (error instanceof UnrecoverableError) throw error;
      this.logger.error(`Failed to process alt-text for post ${postId}`, error);
      this.rethrowClassified(error, `Alt-text failed for post ${postId}`);
    }
  }

  private async handleGenerateEmbedding(
    job: Job<{ postId: string; text: string }, any, string>,
  ) {
    const { postId, text } = job.data ?? {};
    if (!postId) {
      throw new UnrecoverableError('Missing postId for generate-embedding');
    }
    // A post with no words (none written, or its caption emptied): nothing
    // to embed, and an embedding of words it no longer has is dropped. Its
    // topic is `other`.
    if (!text?.trim()) {
      await this.prisma.$executeRaw`
        DELETE FROM post_embeddings WHERE "postId" = ${postId}
      `;
      await this.postTopics.assignWithoutWords(postId);
      return;
    }
    this.logger.log(`Processing embedding for post: ${postId}`);

    let embedding: number[];
    try {
      embedding = await this.aiService.generateEmbedding(text);

      await this.prisma.$executeRaw`
        INSERT INTO post_embeddings ("postId", vector)
        VALUES (${postId}, ${JSON.stringify(embedding)}::vector)
        ON CONFLICT ("postId") 
        DO UPDATE SET vector = EXCLUDED.vector
      `;

      this.logger.log(`Successfully updated embedding for post: ${postId}`);
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to process embedding for post ${postId}: ${errorMessage}`,
      );
      this.rethrowClassified(error, `Embedding failed for post ${postId}`);
    }

    // Its topic, from the embedding just stored (never fails the job).
    await this.postTopics.assignFromEmbedding(postId, embedding);
  }

  private async handleAssignPostTopics() {
    try {
      return await this.postTopics.sweep();
    } catch (error: unknown) {
      this.rethrowClassified(error, 'Post topic sweep failed');
    }
  }

  private async handleGenerateProfileEmbedding(
    job: Job<{ profileId: string; text: string }, any, string>,
  ) {
    const { profileId, text } = job.data ?? {};
    if (!profileId || !text) {
      throw new UnrecoverableError(
        'Missing profileId or text for generate-profile-embedding',
      );
    }
    this.logger.log(`Processing embedding for profile: ${profileId}`);

    try {
      const embedding = await this.aiService.generateEmbedding(text);

      await this.prisma.$executeRaw`
        INSERT INTO profile_embeddings ("profileId", vector)
        VALUES (${profileId}, ${JSON.stringify(embedding)}::vector)
        ON CONFLICT ("profileId")
        DO UPDATE SET vector = EXCLUDED.vector
      `;

      this.logger.log(
        `Successfully updated embedding for profile: ${profileId}`,
      );
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to process embedding for profile ${profileId}: ${errorMessage}`,
      );
      this.rethrowClassified(
        error,
        `Embedding failed for profile ${profileId}`,
      );
    }
  }

  private async notifyAuthorOfModeration(params: {
    authorId: string | null;
    targetType: 'POST' | 'STORY' | 'COMMENT';
    targetId: string;
    status: ModerationStatus;
  }) {
    const { authorId, targetType, targetId, status } = params;
    if (!authorId) return;

    const statusLabel = (
      {
        [ModerationStatus.HIDDEN]: 'hidden',
        [ModerationStatus.FLAGGED]: 'flagged',
        [ModerationStatus.REMOVED]: 'removed',
        [ModerationStatus.VISIBLE]: 'restored',
      } as const
    )[status];

    this.eventEmitter.emit('notification.create', {
      // From CircleSfera, with no sender.
      recipientId: authorId,
      type: NotificationType.MODERATION,
      notice: {
        key: 'content_moderated',
        contentType: targetType,
        status: statusLabel,
        // The assessment is a staff note (scores, categories): it stays on
        // the content for review and is never shown to the author.
        automated: true,
      },
      postId: targetType === 'POST' ? targetId : undefined,
    } satisfies NotificationCreateEvent['payload']);
  }

  // Automatic moderation checked a post or story and found nothing: from now
  // it may be promoted. Only while it is still shown as it was checked: a
  // rule or staff that hid it meanwhile keep it from being promoted.
  private async markModerationPassed(
    targetType: 'POST' | 'STORY' | 'COMMENT',
    targetId: string,
  ) {
    if (targetType === 'COMMENT') return;
    const where = { id: targetId, moderationStatus: ModerationStatus.VISIBLE };
    const data = { moderationPassedAt: new Date() };
    if (targetType === 'POST') {
      await this.prisma.post.updateMany({ where, data });
    } else {
      await this.prisma.story.updateMany({ where, data });
    }
  }

  // Answers whose it is, or nothing when it was left as it is.
  private async hideTargetAndGetAuthorProfileId(
    targetType: 'POST' | 'STORY' | 'COMMENT',
    targetId: string,
    updateData: {
      moderationStatus: ModerationStatus;
      moderationNote: string;
    },
  ): Promise<string | null | undefined> {
    // Never over a stricter decision: what staff removed stays removed, and
    // what is hidden is not shown again for being only flagged.
    const { moderationStatus } = updateData;
    const where = {
      id: targetId,
      moderationStatus: {
        notIn:
          moderationStatus === ModerationStatus.FLAGGED
            ? [ModerationStatus.HIDDEN, ModerationStatus.REMOVED]
            : [ModerationStatus.REMOVED],
      },
    };
    // The six months to appeal hidden or removed content count from now.
    const data =
      updateData.moderationStatus === 'HIDDEN' ||
      updateData.moderationStatus === 'REMOVED'
        ? { ...updateData, moderatedAt: new Date() }
        : updateData;
    const change = { where, data, select: { profileId: true } } as const;
    try {
      const { profileId } =
        targetType === 'POST'
          ? await this.prisma.post.update(change)
          : targetType === 'STORY'
            ? await this.prisma.story.update(change)
            : await this.prisma.comment.update(change);
      return profileId;
    } catch (error) {
      // No such row: deleted, or decided already.
      if ((error as { code?: string })?.code !== 'P2025') throw error;
      this.logger.log(
        `${targetType} ${targetId} is gone or already decided: left as it is`,
      );
      return undefined;
    }
  }

  private async fileAutomatedReportAndNotify(params: {
    targetType: 'POST' | 'STORY' | 'COMMENT';
    targetId: string;
    authorProfileId: string | null;
    assessment: string;
    status: ModerationStatus;
  }) {
    // Filed by CircleSfera itself: no Profile is its reporter.
    await this.prisma.report.create({
      data: {
        targetType: params.targetType,
        targetId: params.targetId,
        reason: 'OTHER',
        details: params.assessment,
      },
    });

    // No strike here: the report goes to the human review queue, and staff
    // decide whether the author gets a warning or a strike.
    await this.notifyAuthorOfModeration({
      authorId: params.authorProfileId,
      targetType: params.targetType,
      targetId: params.targetId,
      status: params.status,
    });
  }

  // Content whose text holds the word or phrase of an active rule goes to the
  // review queue: a report is filed for staff to look at it. Nothing about
  // the content changes: a rule hides nothing, not even from Explore or
  // search; a person decides. One open rule report per piece of
  // content: running again (an edit, a retry) files no second one. A failure
  // here is logged and never stops the other checks.
  private async applyModerationRules(
    targetType: 'POST' | 'STORY' | 'COMMENT',
    targetId: string,
    text: string | undefined,
  ): Promise<boolean> {
    if (!text?.trim()) return false;
    try {
      const rules = await this.prisma.moderationRule.findMany({
        where: { isActive: true },
        select: { keyword: true },
      });
      const normalised = text.normalize('NFC');
      const matched = rules
        .map((rule) => rule.keyword.trim().normalize('NFC'))
        .filter((keyword) => keyword && ruleMatches(normalised, keyword));
      if (matched.length === 0) return false;

      const open = await this.prisma.report.findFirst({
        where: {
          targetType,
          targetId,
          status: 'PENDING',
          details: { startsWith: RULE_REPORT_PREFIX },
        },
        select: { id: true },
      });
      if (open) return true;

      // Filed by CircleSfera itself: no Profile is its reporter.
      await this.prisma.report.create({
        data: {
          targetType,
          targetId,
          reason: 'OTHER',
          details: `${RULE_REPORT_PREFIX} The text matches the rule${matched.length > 1 ? 's' : ''} ${matched.map((k) => `"${k}"`).join(', ')}.`,
        },
      });
      return true;
    } catch (error: unknown) {
      this.logger.error(
        `Could not apply the moderation rules to ${targetType} ${targetId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Not known whether a rule matched: not promotable until it is.
      return true;
    }
  }

  private async handleModerateContent(
    job: Job<
      {
        targetId: string;
        text: string;
        targetType: 'POST' | 'STORY' | 'COMMENT';
        mediaUrls?: string[];
      },
      any,
      string
    >,
  ) {
    const { text } = job.data ?? {};
    let { targetId, targetType, mediaUrls } = job.data ?? {};
    if (!targetId || !targetType) {
      throw new UnrecoverableError(
        'Missing targetId or targetType for moderate-content',
      );
    }

    this.logger.log(`Processing moderation for ${targetType}: ${targetId}`);

    // If mediaUrls not provided, try to fetch them (safety fallback)
    if (!mediaUrls || mediaUrls.length === 0) {
      if (targetType === 'POST') {
        const post = await this.prisma.post.findUnique({
          where: { id: targetId },
          include: { media: true },
        });
        mediaUrls = post?.media
          .map((m) => m.thumbnailUrl || m.url)
          .filter(Boolean) as string[];
      } else if (targetType === 'STORY') {
        const story = await this.prisma.story.findUnique({
          where: { id: targetId },
        });
        if (story)
          mediaUrls = [story.thumbnailUrl || story.url].filter(
            Boolean,
          ) as string[];
      } else if (targetType === 'COMMENT') {
        const comment = await this.prisma.comment.findUnique({
          where: { id: targetId },
        });
        if (comment?.url) mediaUrls = [comment.url];
      }
    }

    // The rules staff keep (words or phrases) are applied first and without
    // the AI service, so they hold even when it is down. Content a rule sent
    // to review is not promotable until staff have looked at it.
    const sentToReview = await this.applyModerationRules(
      targetType,
      targetId,
      text,
    );

    try {
      // Vector Firewall: Pre-check using existing ModerationSignatures
      if (text && text.trim().length > 0) {
        this.logger.log('Checking Vector Firewall...');
        const embedding = await this.aiService.generateEmbedding(text);

        // Find if this text is similar to any known bad signature
        // Using cosine distance operator `<=>`. A distance < 0.1 means similarity > 0.9.
        const matches = await this.prisma.$queryRaw<any[]>`
          SELECT id, category, 1 - (vector <=> ${JSON.stringify(embedding)}::vector) as similarity
          FROM moderation_signatures
          WHERE 1 - (vector <=> ${JSON.stringify(embedding)}::vector) > 0.90
          LIMIT 1;
        `;

        if (matches && matches.length > 0) {
          const match = matches[0];
          this.logger.warn(
            `Vector Firewall triggered! Similarity: ${match.similarity} to category: ${match.category}`,
          );

          const aiAssessment = `[AI Vector Firewall]: Auto-hidden due to high similarity (${Math.round(match.similarity * 100)}%) with known abusive content (Category: ${match.category}).`;

          const updateData = {
            moderationStatus: ModerationStatus.HIDDEN,
            moderationNote: aiAssessment,
          };

          const authorProfileId = await this.hideTargetAndGetAuthorProfileId(
            targetType,
            targetId,
            updateData,
          );
          if (authorProfileId === undefined) return;
          await this.fileAutomatedReportAndNotify({
            targetType,
            targetId,
            authorProfileId,
            assessment: aiAssessment,
            status: ModerationStatus.HIDDEN,
          });

          return; // EXIT EARLY! DO NOT CALL OPENAI
        }
      }

      // If Vector Firewall passes, proceed to OpenAI
      const mod = await this.aiService.moderateContent(text || '', mediaUrls);
      if (mod.flagged) {
        const flags = Object.entries(mod.categories)
          .filter(([, isFlagged]) => isFlagged)
          .map(([key]) => key);

        // Save this new bad signature to the firewall for future blocking
        if (text && text.trim().length > 0) {
          try {
            const badEmbedding = await this.aiService.generateEmbedding(text);
            await this.prisma.$executeRaw`
              INSERT INTO moderation_signatures (id, category, vector, "textPreview")
              VALUES (gen_random_uuid(), ${flags[0] || 'unknown'}, ${JSON.stringify(badEmbedding)}::vector, ${text.substring(0, 500)})
            `;
            this.logger.log(
              `Added new moderation signature to Vector Firewall for category: ${flags[0]}`,
            );
          } catch (err) {
            this.logger.error('Failed to save moderation signature', err);
          }
        }

        const aiAssessment = `[AI Automated Flag]: This content was flagged for: ${flags.join(', ')}`;

        // Determine if we should hide it immediately
        // We hide if it's sexual, hate, harassment, or violence with high score
        const shouldHide =
          mod.categories.sexual ||
          mod.categories['sexual/minors'] ||
          mod.categories.hate ||
          mod.categories.harassment ||
          mod.categories.violence ||
          mod.categories['self-harm'];

        const status: ModerationStatus = shouldHide
          ? ModerationStatus.HIDDEN
          : ModerationStatus.FLAGGED;

        const updateData = {
          moderationStatus: status,
          moderationNote: aiAssessment,
        };

        const authorProfileId = await this.hideTargetAndGetAuthorProfileId(
          targetType,
          targetId,
          updateData,
        );
        if (authorProfileId === undefined) return;
        await this.fileAutomatedReportAndNotify({
          targetType,
          targetId,
          authorProfileId,
          assessment: aiAssessment,
          status,
        });
        this.logger.warn(
          `AI automatically set ${targetType} ${targetId} to ${status} for ${flags.join(', ')}`,
        );
      } else if (!sentToReview) {
        await this.markModerationPassed(targetType, targetId);
      }
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to process moderation for ${targetType} ${targetId}: ${errorMessage}`,
      );
      this.rethrowClassified(
        error,
        `Moderation failed for ${targetType} ${targetId}`,
      );
    }
  }
}
