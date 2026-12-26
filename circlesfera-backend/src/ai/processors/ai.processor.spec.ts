import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { ModerationStatus, NotificationType } from '@prisma/client';
import { Job, UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AIService } from '../ai.service.js';
import { PostTopicsService } from '../post-topics/post-topics.service.js';
import {
  AIProcessor,
  ASSIGN_POST_TOPICS_JOB,
  ruleMatches,
} from './ai.processor.js';

describe('AIProcessor', () => {
  let processor: AIProcessor;
  let aiService: {
    generateEmbedding: ReturnType<typeof vi.fn>;
    moderateContent: ReturnType<typeof vi.fn>;
    generateAltText: ReturnType<typeof vi.fn>;
    transcribeAudio: ReturnType<typeof vi.fn>;
  };
  let prisma: {
    post: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
    story: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
    comment: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    moderationRule: { findMany: ReturnType<typeof vi.fn> };
    postMedia: { update: ReturnType<typeof vi.fn> };
    profile: { findUnique: ReturnType<typeof vi.fn> };
    user: { update: ReturnType<typeof vi.fn> };
    report: {
      create: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
  };
  let eventEmitter: {
    emit: ReturnType<typeof vi.fn>;
  };
  let postTopics: {
    assignFromEmbedding: ReturnType<typeof vi.fn>;
    assignWithoutWords: ReturnType<typeof vi.fn>;
    sweep: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    postTopics = {
      assignFromEmbedding: vi.fn().mockResolvedValue('music'),
      assignWithoutWords: vi.fn().mockResolvedValue(undefined),
      sweep: vi.fn(),
    };
    aiService = {
      generateEmbedding: vi.fn(),
      moderateContent: vi.fn(),
      generateAltText: vi.fn(),
      transcribeAudio: vi.fn(),
    };

    prisma = {
      post: {
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      story: {
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        count: vi.fn().mockResolvedValue(0),
      },
      comment: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      moderationRule: { findMany: vi.fn().mockResolvedValue([]) },
      postMedia: { update: vi.fn() },
      profile: { findUnique: vi.fn() },
      user: { update: vi.fn() },
      report: { create: vi.fn(), findFirst: vi.fn() },
      $executeRaw: vi.fn(),
      $queryRaw: vi.fn(),
    };

    eventEmitter = {
      emit: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AIProcessor,
        { provide: AIService, useValue: aiService },
        { provide: PrismaService, useValue: prisma },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: PostTopicsService, useValue: postTopics },
      ],
    }).compile();

    processor = module.get<AIProcessor>(AIProcessor);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(processor).toBeDefined();
  });

  describe('process switch routing', () => {
    it('throws UnrecoverableError for unknown job name', async () => {
      const job = { name: 'invalid-job', data: {} } as Job;
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
      await expect(processor.process(job)).rejects.toThrow(
        /Unknown job name in ai queue/,
      );
    });
  });

  describe('transcribe-edit-clip', () => {
    it('throws UnrecoverableError if mediaUrl is missing', async () => {
      const job = { name: 'transcribe-edit-clip', data: {} } as Job;
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('transcribes audio and returns segments successfully', async () => {
      const job = {
        id: 'job-1',
        name: 'transcribe-edit-clip',
        data: { mediaUrl: 'https://cdn.example.com/clip.mp4' },
      } as Job;

      const segments = [{ start: 0, end: 5, text: 'Hello' }];
      aiService.transcribeAudio.mockResolvedValue(segments);

      const result = await processor.process(job);
      expect(result).toEqual({ segments });
      expect(aiService.transcribeAudio).toHaveBeenCalledWith(
        'https://cdn.example.com/clip.mp4',
      );
    });

    it('catches and rethrows Error instance with logging', async () => {
      const job = {
        id: 'job-1',
        name: 'transcribe-edit-clip',
        data: { mediaUrl: 'https://cdn.example.com/clip.mp4' },
      } as Job;

      aiService.transcribeAudio.mockRejectedValue(new Error('Whisper timeout'));

      await expect(processor.process(job)).rejects.toThrow('Whisper timeout');
    });

    it('catches and rethrows non-Error instance with logging', async () => {
      const job = {
        id: 'job-1',
        name: 'transcribe-edit-clip',
        data: { mediaUrl: 'https://cdn.example.com/clip.mp4' },
      } as Job;

      aiService.transcribeAudio.mockRejectedValue('Fatal network error');

      await expect(processor.process(job)).rejects.toBe('Fatal network error');
    });
  });

  describe('generate-alt-text', () => {
    it('throws UnrecoverableError when postId is missing', async () => {
      const job = { name: 'generate-alt-text', data: {} } as Job;
      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('throws UnrecoverableError when post is not found', async () => {
      const job = { name: 'generate-alt-text', data: { postId: 'p-1' } } as Job;
      prisma.post.findUnique.mockResolvedValue(null);

      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
      await expect(processor.process(job)).rejects.toThrow(/Post not found/);
    });

    it('returns early if post has no media', async () => {
      const job = { name: 'generate-alt-text', data: { postId: 'p-1' } } as Job;
      prisma.post.findUnique.mockResolvedValue({ id: 'p-1', media: [] });

      await processor.process(job);
      expect(aiService.generateAltText).not.toHaveBeenCalled();
    });

    it('generates alt text for image media missing altText', async () => {
      const job = { name: 'generate-alt-text', data: { postId: 'p-1' } } as Job;
      prisma.post.findUnique.mockResolvedValue({
        id: 'p-1',
        media: [
          {
            id: 'm-1',
            type: 'image',
            url: 'http://img1.jpg',
            standardUrl: null,
            altText: null,
          },
          {
            id: 'm-2',
            type: 'image',
            url: 'http://img2.jpg',
            standardUrl: 'http://img2-std.jpg',
            altText: null,
          },
          { id: 'm-3', type: 'video', url: 'http://vid.mp4', altText: null },
          {
            id: 'm-4',
            type: 'image',
            url: 'http://img4.jpg',
            altText: 'Already has text',
          },
        ],
      });

      aiService.generateAltText.mockResolvedValueOnce('Description 1');
      aiService.generateAltText.mockResolvedValueOnce('Description 2');

      await processor.process(job);

      expect(aiService.generateAltText).toHaveBeenCalledTimes(2);
      expect(aiService.generateAltText).toHaveBeenNthCalledWith(
        1,
        'http://img1.jpg',
      );
      expect(aiService.generateAltText).toHaveBeenNthCalledWith(
        2,
        'http://img2-std.jpg',
      );

      expect(prisma.postMedia.update).toHaveBeenCalledWith({
        where: { id: 'm-1' },
        data: { altText: 'Description 1' },
      });
      expect(prisma.postMedia.update).toHaveBeenCalledWith({
        where: { id: 'm-2' },
        data: { altText: 'Description 2' },
      });
    });

    it('catches and rethrows errors in alt-text generation', async () => {
      const job = { name: 'generate-alt-text', data: { postId: 'p-1' } } as Job;
      prisma.post.findUnique.mockRejectedValue(new Error('DB failure'));

      await expect(processor.process(job)).rejects.toThrow('DB failure');
    });
  });

  describe('generate-embedding', () => {
    it('throws UnrecoverableError when postId is missing', async () => {
      await expect(
        processor.process({
          name: 'generate-embedding',
          data: { text: 'hi' },
        } as Job),
      ).rejects.toThrow(UnrecoverableError);
    });

    it('gives a post with no words `other`, embeds nothing and drops an embedding of words it no longer has', async () => {
      for (const data of [
        { postId: 'p-1' },
        { postId: 'p-1', text: '' },
        { postId: 'p-1', text: '   ' },
      ]) {
        prisma.$executeRaw.mockClear();
        postTopics.assignWithoutWords.mockClear();

        await processor.process({ name: 'generate-embedding', data } as Job);

        const sql = (prisma.$executeRaw.mock.calls[0][0] as string[]).join('?');
        expect(sql).toContain('DELETE FROM post_embeddings WHERE "postId" = ?');
        expect(prisma.$executeRaw.mock.calls[0][1]).toBe('p-1');
        expect(postTopics.assignWithoutWords).toHaveBeenCalledWith('p-1');
      }
      expect(aiService.generateEmbedding).not.toHaveBeenCalled();
      expect(postTopics.assignFromEmbedding).not.toHaveBeenCalled();
    });

    it('generates embedding and updates database', async () => {
      const job = {
        name: 'generate-embedding',
        data: { postId: 'p-1', text: 'Some cool post text' },
      } as Job;

      aiService.generateEmbedding.mockResolvedValue([0.1, 0.2, 0.3]);
      prisma.$executeRaw.mockResolvedValue(1);

      await processor.process(job);

      expect(aiService.generateEmbedding).toHaveBeenCalledWith(
        'Some cool post text',
      );
      expect(prisma.$executeRaw).toHaveBeenCalled();
    });

    it('gives the post its topic from the embedding, once it is stored', async () => {
      aiService.generateEmbedding.mockResolvedValue([0.1, 0.2, 0.3]);
      prisma.$executeRaw.mockResolvedValue(1);

      await processor.process({
        name: 'generate-embedding',
        data: { postId: 'p-1', text: 'Concierto esta noche' },
      } as Job);

      expect(postTopics.assignFromEmbedding).toHaveBeenCalledWith(
        'p-1',
        [0.1, 0.2, 0.3],
      );
      expect(
        postTopics.assignFromEmbedding.mock.invocationCallOrder[0],
      ).toBeGreaterThan(prisma.$executeRaw.mock.invocationCallOrder[0]);
    });

    it('gives no topic when the embedding could not be made or stored', async () => {
      aiService.generateEmbedding.mockResolvedValue([0.1, 0.2, 0.3]);
      prisma.$executeRaw.mockRejectedValue(new Error('db down'));

      await expect(
        processor.process({
          name: 'generate-embedding',
          data: { postId: 'p-1', text: 'Some text' },
        } as Job),
      ).rejects.toThrow('db down');
      expect(postTopics.assignFromEmbedding).not.toHaveBeenCalled();
    });

    it('catches and rethrows Error instance on failure', async () => {
      const job = {
        name: 'generate-embedding',
        data: { postId: 'p-1', text: 'Some text' },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue(
        new Error('Embedding fail'),
      );

      await expect(processor.process(job)).rejects.toThrow('Embedding fail');
      expect(postTopics.assignFromEmbedding).not.toHaveBeenCalled();
    });

    it('catches and rethrows non-Error instance on failure', async () => {
      const job = {
        name: 'generate-embedding',
        data: { postId: 'p-1', text: 'Some text' },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue('String error');

      await expect(processor.process(job)).rejects.toBe('String error');
    });

    it('wraps a permanent OpenAI error (400) in UnrecoverableError instead of retrying', async () => {
      const { APIError } = await import('openai');
      const job = {
        name: 'generate-embedding',
        data: { postId: 'p-1', text: 'Some text' },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue(
        new APIError(400, {}, 'bad request', new Headers()),
      );

      await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    });

    it('rethrows a transient OpenAI error (429) unchanged so BullMQ retries it', async () => {
      const { APIError } = await import('openai');
      const job = {
        name: 'generate-embedding',
        data: { postId: 'p-1', text: 'Some text' },
      } as Job;

      const rateLimitError = new APIError(
        429,
        {},
        'rate limited',
        new Headers(),
      );
      aiService.generateEmbedding.mockRejectedValue(rateLimitError);

      await expect(processor.process(job)).rejects.toBe(rateLimitError);
    });
  });

  describe(ASSIGN_POST_TOPICS_JOB, () => {
    it('runs the sweep of posts without a topic', async () => {
      const result = { scanned: 3, assigned: 3 };
      postTopics.sweep.mockResolvedValue(result);
      await expect(
        processor.process({ name: ASSIGN_POST_TOPICS_JOB, data: {} } as Job),
      ).resolves.toBe(result);
    });

    it('does not retry a sweep the AI provider refused for good', async () => {
      const { APIError } = await import('openai');
      postTopics.sweep.mockRejectedValue(
        new APIError(401, {}, 'bad key', new Headers()),
      );
      await expect(
        processor.process({ name: ASSIGN_POST_TOPICS_JOB, data: {} } as Job),
      ).rejects.toThrow(UnrecoverableError);
    });
  });

  describe('generate-profile-embedding', () => {
    it('throws UnrecoverableError when profileId or text is missing', async () => {
      await expect(
        processor.process({
          name: 'generate-profile-embedding',
          data: { text: 'bio' },
        } as Job),
      ).rejects.toThrow(UnrecoverableError);

      await expect(
        processor.process({
          name: 'generate-profile-embedding',
          data: { profileId: 'prof-1' },
        } as Job),
      ).rejects.toThrow(UnrecoverableError);
    });

    it('generates profile embedding and updates database', async () => {
      const job = {
        name: 'generate-profile-embedding',
        data: { profileId: 'prof-1', text: 'My cool bio' },
      } as Job;

      aiService.generateEmbedding.mockResolvedValue([0.5, 0.6]);
      prisma.$executeRaw.mockResolvedValue(1);

      await processor.process(job);

      expect(aiService.generateEmbedding).toHaveBeenCalledWith('My cool bio');
      expect(prisma.$executeRaw).toHaveBeenCalled();
    });

    it('catches and rethrows Error instance on failure', async () => {
      const job = {
        name: 'generate-profile-embedding',
        data: { profileId: 'prof-1', text: 'bio' },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue(
        new Error('Profile embedding fail'),
      );

      await expect(processor.process(job)).rejects.toThrow(
        'Profile embedding fail',
      );
    });

    it('catches and rethrows non-Error instance on failure', async () => {
      const job = {
        name: 'generate-profile-embedding',
        data: { profileId: 'prof-1', text: 'bio' },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue('Non-error fail');

      await expect(processor.process(job)).rejects.toBe('Non-error fail');
    });
  });

  describe('ruleMatches', () => {
    it('matches whole words and phrases, in any case, with accents as written', () => {
      expect(ruleMatches('Compra SPAM ya!', 'spam')).toBe(true);
      expect(ruleMatches('spammer', 'spam')).toBe(false);
      expect(ruleMatches('una estafa clara', 'estafa clara')).toBe(true);
      expect(ruleMatches('la canción', 'canción')).toBe(true);
      expect(ruleMatches('la cancion', 'canción')).toBe(false);
      // Characters of a regular expression in a rule are taken literally.
      expect(ruleMatches('gana $$$ hoy', '$$$')).toBe(true);
      expect(ruleMatches('a.b', 'a+b')).toBe(false);
    });
  });

  describe('what automatic moderation lets be promoted', () => {
    const job = (targetType: string, text = 'Recetas de temporada') =>
      ({
        name: 'moderate-content',
        data: { targetId: 't-1', targetType, text, mediaUrls: ['m'] },
      }) as Job;

    beforeEach(() => {
      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]);
      prisma.moderationRule.findMany.mockResolvedValue([]);
      aiService.moderateContent.mockResolvedValue({
        flagged: false,
        categories: {},
        category_scores: {},
      });
    });

    it.each([
      ['POST', 'post'],
      ['STORY', 'story'],
    ] as const)(
      'marks a %s it found nothing in as passed, while it is still shown',
      async (type, model) => {
        await processor.process(job(type));

        expect(prisma[model].updateMany).toHaveBeenCalledWith({
          where: { id: 't-1', moderationStatus: 'VISIBLE' },
          data: { moderationPassedAt: expect.any(Date) },
        });
      },
    );

    it('marks nothing on a comment, which is never promoted', async () => {
      await processor.process(job('COMMENT'));
      expect(prisma.comment.updateMany).not.toHaveBeenCalled();
      expect(prisma.post.updateMany).not.toHaveBeenCalled();
    });

    it('marks a post with no words as passed once its picture is clean', async () => {
      await processor.process(job('POST', ''));
      expect(prisma.post.updateMany).toHaveBeenCalled();
    });

    it('leaves a post a rule sent to review unpromotable', async () => {
      prisma.moderationRule.findMany.mockResolvedValue([{ keyword: 'estafa' }]);
      prisma.report.findFirst.mockResolvedValue({ id: 'open-report' });

      await processor.process(job('POST', 'Una estafa'));

      expect(prisma.post.updateMany).not.toHaveBeenCalled();
    });

    it('leaves a post unpromotable when the rules cannot be read', async () => {
      prisma.moderationRule.findMany.mockRejectedValue(new Error('db down'));

      await processor.process(job('POST'));

      expect(prisma.post.updateMany).not.toHaveBeenCalled();
    });

    it('leaves a post the AI flagged unpromotable', async () => {
      prisma.post.update.mockResolvedValue({ profileId: 'author-1' });
      aiService.moderateContent.mockResolvedValue({
        flagged: true,
        categories: { spam: true },
        category_scores: {},
      });

      await processor.process(job('POST'));

      expect(prisma.post.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: { moderationPassedAt: expect.any(Date) },
        }),
      );
    });
  });

  describe('moderation rules', () => {
    const ruleJob = (targetType: string, text: string) =>
      ({
        name: 'moderate-content',
        data: { targetId: 't-1', targetType, text, mediaUrls: ['m'] },
      }) as Job;

    beforeEach(() => {
      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]);
      aiService.moderateContent.mockResolvedValue({
        flagged: false,
        categories: {},
        category_scores: {},
      });
      prisma.report.findFirst.mockResolvedValue(null);
    });

    it.each([
      ['POST', 'post'],
      ['STORY', 'story'],
      ['COMMENT', 'comment'],
    ] as const)(
      'sends a %s that matches an active rule to review, changing nothing about it',
      async (type, model) => {
        prisma.moderationRule.findMany.mockResolvedValue([
          { keyword: 'estafa' },
          { keyword: 'otra' },
        ]);

        await processor.process(ruleJob(type, 'Esto es una ESTAFA'));

        expect(prisma.moderationRule.findMany).toHaveBeenCalledWith({
          where: { isActive: true },
          select: { keyword: true },
        });
        expect(prisma.report.create).toHaveBeenCalledWith({
          data: {
            targetType: type,
            targetId: 't-1',
            reason: 'OTHER',
            details: '[Moderation rule]: The text matches the rule "estafa".',
          },
        });
        // Nothing hides it, from anyone: a person decides.
        expect(prisma[model].updateMany).not.toHaveBeenCalled();
        expect(prisma[model].update).not.toHaveBeenCalled();
        // The automatic checks still run after the rules.
        expect(aiService.moderateContent).toHaveBeenCalled();
      },
    );

    it('files no second report while one from a rule is open', async () => {
      prisma.moderationRule.findMany.mockResolvedValue([{ keyword: 'estafa' }]);
      prisma.report.findFirst.mockResolvedValue({ id: 'r1' });

      await processor.process(ruleJob('POST', 'una estafa'));

      expect(prisma.report.findFirst).toHaveBeenCalledWith({
        where: {
          targetType: 'POST',
          targetId: 't-1',
          status: 'PENDING',
          details: { startsWith: '[Moderation rule]:' },
        },
        select: { id: true },
      });
      expect(prisma.report.create).not.toHaveBeenCalled();
    });

    it('does nothing when no rule matches, or the text is empty', async () => {
      prisma.moderationRule.findMany.mockResolvedValue([{ keyword: 'estafa' }]);

      await processor.process(ruleJob('POST', 'un texto normal'));
      await processor.process(ruleJob('POST', '   '));

      expect(prisma.report.create).not.toHaveBeenCalled();
    });

    it('files the report as CircleSfera, naming no Profile as its reporter', async () => {
      prisma.moderationRule.findMany.mockResolvedValue([{ keyword: 'estafa' }]);

      await processor.process(ruleJob('POST', 'una estafa'));

      const { data } = prisma.report.create.mock.calls[0][0];
      expect(data).not.toHaveProperty('reporterId');
    });

    it('a failure of the rules is logged and the automatic checks still run', async () => {
      prisma.moderationRule.findMany.mockRejectedValue(new Error('db'));

      await processor.process(ruleJob('POST', 'una estafa'));

      expect(aiService.moderateContent).toHaveBeenCalled();
    });

    it('matches a phrase across any run of spaces or line breaks', () => {
      expect(ruleMatches('una estafa\n  clara', 'estafa clara')).toBe(true);
      expect(ruleMatches('una estafaclara', 'estafa clara')).toBe(false);
    });
  });

  describe('moderate-content', () => {
    it('throws UnrecoverableError when targetId or targetType is missing', async () => {
      await expect(
        processor.process({
          name: 'moderate-content',
          data: { targetType: 'POST' },
        } as Job),
      ).rejects.toThrow(UnrecoverableError);

      await expect(
        processor.process({
          name: 'moderate-content',
          data: { targetId: 't-1' },
        } as Job),
      ).rejects.toThrow(UnrecoverableError);
    });

    it('fetches media URLs for POST when not provided', async () => {
      const job = {
        name: 'moderate-content',
        data: { targetId: 'p-1', targetType: 'POST', text: 'Clean text' },
      } as Job;

      prisma.post.findUnique.mockResolvedValue({
        id: 'p-1',
        media: [
          { url: 'http://img1.png', thumbnailUrl: null },
          { url: 'http://img2.png', thumbnailUrl: 'http://thumb2.png' },
        ],
      });

      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]); // No firewall match
      aiService.moderateContent.mockResolvedValue({
        flagged: false,
        categories: {},
        category_scores: {},
      });

      await processor.process(job);

      expect(prisma.post.findUnique).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        include: { media: true },
      });
      expect(aiService.moderateContent).toHaveBeenCalledWith('Clean text', [
        'http://img1.png',
        'http://thumb2.png',
      ]);
    });

    it('fetches media URLs for STORY when not provided', async () => {
      const job = {
        name: 'moderate-content',
        data: { targetId: 's-1', targetType: 'STORY', text: 'Story caption' },
      } as Job;

      prisma.story.findUnique.mockResolvedValue({
        id: 's-1',
        url: 'http://story.png',
        thumbnailUrl: null,
      });

      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]);
      aiService.moderateContent.mockResolvedValue({
        flagged: false,
        categories: {},
        category_scores: {},
      });

      await processor.process(job);

      expect(prisma.story.findUnique).toHaveBeenCalledWith({
        where: { id: 's-1' },
      });
      expect(aiService.moderateContent).toHaveBeenCalledWith('Story caption', [
        'http://story.png',
      ]);
    });

    it('fetches media URLs for COMMENT when not provided', async () => {
      const job = {
        name: 'moderate-content',
        data: { targetId: 'c-1', targetType: 'COMMENT', text: 'Comment text' },
      } as Job;

      prisma.comment.findUnique.mockResolvedValue({
        id: 'c-1',
        url: 'http://comment-media.png',
      });

      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]);
      aiService.moderateContent.mockResolvedValue({
        flagged: false,
        categories: {},
        category_scores: {},
      });

      await processor.process(job);

      expect(prisma.comment.findUnique).toHaveBeenCalledWith({
        where: { id: 'c-1' },
      });
      expect(aiService.moderateContent).toHaveBeenCalledWith('Comment text', [
        'http://comment-media.png',
      ]);
    });

    it.each([
      ['a known signature', [{ id: 's', category: 'hate', similarity: 0.95 }]],
      ['the check of the service', []],
    ])(
      'leaves alone what staff removed, or is gone, when %s flags it',
      async (_what, matches) => {
        aiService.generateEmbedding.mockResolvedValue([0.9]);
        prisma.$queryRaw.mockResolvedValue(matches);
        aiService.moderateContent.mockResolvedValue({
          flagged: true,
          categories: { illicit: true },
        });
        prisma.post.update.mockRejectedValue(
          Object.assign(new Error('no row'), { code: 'P2025' }),
        );

        await processor.process({
          name: 'moderate-content',
          data: {
            targetId: 'p-gone',
            targetType: 'POST',
            text: 'text',
            mediaUrls: ['a.jpg'],
          },
        } as Job);

        expect(prisma.post.update).toHaveBeenCalledTimes(1);
        expect(prisma.report.create).not.toHaveBeenCalled();
        expect(eventEmitter.emit).not.toHaveBeenCalled();
      },
    );

    it('triggers Vector Firewall and blocks content early without calling OpenAI', async () => {
      const job = {
        name: 'moderate-content',
        data: { targetId: 'p-bad', targetType: 'POST', text: 'very bad text' },
      } as Job;

      aiService.generateEmbedding.mockResolvedValue([0.9, 0.9]);
      prisma.$queryRaw.mockResolvedValue([
        { id: 'sig-1', category: 'hate', similarity: 0.95 },
      ]);

      prisma.post.update.mockResolvedValue({ profileId: 'author-prof-1' });

      await processor.process(job);

      expect(prisma.post.update).toHaveBeenCalledWith({
        where: { id: 'p-bad', moderationStatus: { notIn: ['REMOVED'] } },
        data: {
          moderationStatus: ModerationStatus.HIDDEN,
          moderationNote: expect.stringContaining('[AI Vector Firewall]'),
          moderatedAt: expect.any(Date),
        },
        select: { profileId: true },
      });

      expect(prisma.report.create).toHaveBeenCalledWith({
        data: {
          targetType: 'POST',
          targetId: 'p-bad',
          reason: 'OTHER',
          details: expect.stringContaining('[AI Vector Firewall]'),
        },
      });

      // Hiding files one report for human review and never adds a strike:
      // staff decide on warnings and strikes.
      expect(prisma.report.create).toHaveBeenCalledTimes(1);
      expect(prisma.user.update).not.toHaveBeenCalled();

      expect(eventEmitter.emit).toHaveBeenCalledWith('notification.create', {
        recipientId: 'author-prof-1',
        type: NotificationType.MODERATION,
        notice: expect.objectContaining({
          key: 'content_moderated',
          status: 'hidden',
          automated: true,
        }),
        postId: 'p-bad',
      });
      // The classifier's staff note never reaches the author.
      const notice = vi
        .mocked(eventEmitter.emit)
        .mock.calls.find(([name]) => name === 'notification.create')?.[1] as {
        notice: { note?: string };
      };
      expect(notice.notice.note).toBeUndefined();

      expect(aiService.moderateContent).not.toHaveBeenCalled();
    });

    it('files and tells as CircleSfera when the Vector Firewall hides a story', async () => {
      const job = {
        name: 'moderate-content',
        data: {
          targetId: 's-bad',
          targetType: 'STORY',
          text: 'story bad text',
        },
      } as Job;

      aiService.generateEmbedding.mockResolvedValue([0.9]);
      prisma.$queryRaw.mockResolvedValue([
        { id: 'sig-1', category: 'hate', similarity: 0.92 },
      ]);
      prisma.story.update.mockResolvedValue({ profileId: 'author-prof-2' });

      await processor.process(job);

      // Filed and told by CircleSfera, whether or not any member of staff
      // has a Profile: no reporter, no sender.
      expect(prisma.story.update).toHaveBeenCalled();
      const { data } = prisma.report.create.mock.calls[0][0];
      expect(data).not.toHaveProperty('reporterId');
      const [, payload] = vi
        .mocked(eventEmitter.emit)
        .mock.calls.find(([name]) => name === 'notification.create') as [
        string,
        Record<string, unknown>,
      ];
      expect(payload).toMatchObject({ recipientId: 'author-prof-2' });
      expect(payload).not.toHaveProperty('senderId');
    });

    it('handles Vector Firewall trigger for COMMENT with non-existent author profile', async () => {
      const job = {
        name: 'moderate-content',
        data: { targetId: 'c-bad', targetType: 'COMMENT', text: 'comment bad' },
      } as Job;

      aiService.generateEmbedding.mockResolvedValue([0.9]);
      prisma.$queryRaw.mockResolvedValue([
        { id: 'sig-1', category: 'violence', similarity: 0.99 },
      ]);
      prisma.comment.update.mockResolvedValue({ profileId: null });

      await processor.process(job);

      expect(prisma.comment.update).toHaveBeenCalled();
      expect(prisma.report.create).toHaveBeenCalledTimes(1); // Only the target report, no strike or notification
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('moderates content via OpenAI, flagging without hiding when no severe category', async () => {
      const job = {
        name: 'moderate-content',
        data: {
          targetId: 'p-flagged',
          targetType: 'POST',
          text: 'some questionable text',
        },
      } as Job;

      prisma.post.findUnique.mockResolvedValue({ id: 'p-flagged', media: [] });
      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]); // firewall clean

      aiService.moderateContent.mockResolvedValue({
        flagged: true,
        categories: { illicit: true },
        category_scores: { illicit: 0.8 },
      });

      prisma.post.update.mockResolvedValue({ profileId: 'author-prof-3' });

      await processor.process(job);

      // Signature inserted into firewall
      expect(prisma.$executeRaw).toHaveBeenCalled();

      expect(prisma.post.update).toHaveBeenCalledWith({
        where: {
          id: 'p-flagged',
          moderationStatus: { notIn: ['HIDDEN', 'REMOVED'] },
        },
        data: {
          moderationStatus: ModerationStatus.FLAGGED,
          moderationNote: expect.stringContaining('illicit'),
        },
        select: { profileId: true },
      });

      // Automated moderation never adds a strike.
      expect(prisma.user.update).not.toHaveBeenCalled();

      expect(eventEmitter.emit).toHaveBeenCalledWith('notification.create', {
        recipientId: 'author-prof-3',
        type: NotificationType.MODERATION,
        notice: expect.objectContaining({ status: 'flagged' }),
        postId: 'p-flagged',
      });
    });

    it('handles failure when inserting bad embedding to vector firewall gracefully', async () => {
      const job = {
        name: 'moderate-content',
        data: {
          targetId: 'p-flagged-2',
          targetType: 'POST',
          text: 'violating words',
        },
      } as Job;

      prisma.post.findUnique.mockResolvedValue({
        id: 'p-flagged-2',
        media: [],
      });
      aiService.generateEmbedding.mockResolvedValue([0.1]);
      prisma.$queryRaw.mockResolvedValue([]);

      aiService.moderateContent.mockResolvedValue({
        flagged: true,
        categories: { sexual: true },
        category_scores: { sexual: 0.99 },
      });

      // Cause $executeRaw to fail on signature insertion
      prisma.$executeRaw.mockRejectedValue(
        new Error('Unique violation in signatures'),
      );

      prisma.post.update.mockResolvedValue({ profileId: 'author-prof-4' });

      // Should not throw, should continue to hide and notify
      await processor.process(job);

      expect(prisma.post.update).toHaveBeenCalledWith({
        where: { id: 'p-flagged-2', moderationStatus: { notIn: ['REMOVED'] } },
        data: {
          moderationStatus: ModerationStatus.HIDDEN,
          moderationNote: expect.stringContaining('sexual'),
          moderatedAt: expect.any(Date),
        },
        select: { profileId: true },
      });
    });

    it('tests all shouldHide categories: harassment, violence, self-harm, sexual/minors', async () => {
      for (const cat of [
        'harassment',
        'violence',
        'self-harm',
        'sexual/minors',
      ] as const) {
        const job = {
          name: 'moderate-content',
          data: {
            targetId: `s-${cat}`,
            targetType: 'STORY',
            text: 'test text',
          },
        } as Job;

        prisma.story.findUnique.mockResolvedValue({
          id: `s-${cat}`,
          url: 'http://img.png',
        });
        aiService.generateEmbedding.mockResolvedValue([0.1]);
        prisma.$queryRaw.mockResolvedValue([]);

        aiService.moderateContent.mockResolvedValue({
          flagged: true,
          categories: { [cat]: true },
          category_scores: { [cat]: 0.95 },
        });

        prisma.story.update.mockResolvedValue({ profileId: 'author-prof-5' });

        await processor.process(job);

        expect(prisma.story.update).toHaveBeenCalledWith({
          where: { id: `s-${cat}`, moderationStatus: { notIn: ['REMOVED'] } },
          data: {
            moderationStatus: ModerationStatus.HIDDEN,
            moderationNote: expect.stringContaining(cat),
            // The six months to appeal count from now, as for a post.
            moderatedAt: expect.any(Date),
          },
          select: { profileId: true },
        });

        // For STORY, postId should be undefined
        expect(eventEmitter.emit).toHaveBeenCalledWith(
          'notification.create',
          expect.objectContaining({
            postId: undefined,
          }),
        );
      }
    });

    it('catches and rethrows Error instance during moderation', async () => {
      const job = {
        name: 'moderate-content',
        data: {
          targetId: 'p-err',
          targetType: 'POST',
          text: 'err',
          mediaUrls: ['http://img.jpg'],
        },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue(
        new Error('Fatal AI failure'),
      );

      await expect(processor.process(job)).rejects.toThrow('Fatal AI failure');
    });

    it('catches and rethrows non-Error instance during moderation', async () => {
      const job = {
        name: 'moderate-content',
        data: {
          targetId: 'p-err-2',
          targetType: 'POST',
          text: 'err',
          mediaUrls: ['http://img.jpg'],
        },
      } as Job;

      aiService.generateEmbedding.mockRejectedValue('String AI error');

      await expect(processor.process(job)).rejects.toBe('String AI error');
    });
  });
});
