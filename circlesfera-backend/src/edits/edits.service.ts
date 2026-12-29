import { ErrorCode } from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  HttpException as NestHttpException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { AIService } from '../ai/ai.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { hasPlanFeature } from '../common/policies/plan-feature.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  DELETION_TRANSACTION,
  StoredFilesService,
} from '../uploads/services/stored-files.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { CreateEditDto } from './dto/create-edit.dto.js';
import { UpdateEditDto } from './dto/update-edit.dto.js';

const CAPTIONS_FLAG = 'studio_ai_captions';

interface StudioClip {
  id?: string;
  type?: string;
  fileUrl?: string;
  audioId?: unknown;
}

@Injectable()
export class EditsService {
  private readonly logger = new Logger(EditsService.name);

  constructor(
    private prisma: PrismaService,
    @Inject(UploadsService) private readonly uploadsService: UploadsService,
    @Inject(AIService) private readonly aiService: AIService,
    @InjectQueue('ai-processing') private readonly aiQueue: Queue,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
  ) {}

  async create(profileId: string, createEditDto: CreateEditDto) {
    // Only the sending Profile's own stored files can be attached.
    await this.storedFiles.assertOwnedBy(
      profileId,
      await this.ownFilesOf(createEditDto.state, createEditDto.mediaUrl),
    );
    try {
      if (!this.prisma.editProject) {
        throw new Error(
          'Prisma EditProject model is undefined. Prisma client was not generated correctly in production.',
        );
      }
      return await this.prisma.editProject.create({
        data: {
          profileId,
          mediaUrl: createEditDto.mediaUrl,
          mediaType: createEditDto.mediaType || 'image',
          name: createEditDto.name,
          state: createEditDto.state,
        },
      });
    } catch (error: unknown) {
      this.logger.error('Failed to create edit project', error);
      throw new NestHttpException(
        {
          errorCode: ErrorCode.INTERNAL_SERVER_ERROR,
          message: 'Failed to create edit project',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async studioPro(profileId: string) {
    return { pro: await hasPlanFeature(this.prisma, profileId, 'studio_pro') };
  }

  async findAll(profileId: string) {
    return this.prisma.editProject.findMany({
      where: { profileId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async findOne(profileId: string, id: string) {
    const edit = await this.prisma.editProject.findFirst({
      where: { id, profileId },
    });

    if (!edit) {
      throw AppException.NotFound(
        ErrorCode.EDIT_PROJECT_NOT_FOUND,
        'Edit project not found',
      );
    }

    return edit;
  }

  async update(profileId: string, id: string, updateEditDto: UpdateEditDto) {
    const edit = await this.findOne(profileId, id);
    // A clip added must be the Profile's own stored file; the clips the
    // project already has are sent back as they are.
    const kept = new Set(this.collectStudioMediaUrls(edit.state));
    await this.storedFiles.assertOwnedBy(
      profileId,
      (await this.ownFilesOf(updateEditDto.state)).filter(
        (url) => !kept.has(url),
      ),
    );

    return this.prisma.editProject.update({
      where: { id: edit.id },
      data: {
        name: updateEditDto.name !== undefined ? updateEditDto.name : edit.name,
        state:
          updateEditDto.state !== undefined
            ? updateEditDto.state
            : (edit.state as object),
      },
    });
  }

  /**
   * The files of a project that must be the Profile's own: every file it
   * shows except a song of the audio library, which a clip names by its id
   * and which is accepted only at that song's own address. A clip naming a
   * song with any other address is checked as the Profile's file. The file the
   * project is shown by (`mediaUrl`), that of its first clip, follows the same
   * rule.
   */
  private async ownFilesOf(
    state: unknown,
    mediaUrl?: string,
  ): Promise<string[]> {
    const urls = [
      ...(mediaUrl === undefined ? [] : [mediaUrl]),
      ...this.collectStudioMediaUrls(state),
    ];
    const songs = this.collectLibrarySongs(state);
    if (!songs.length) return urls;
    const library = await this.prisma.audio.findMany({
      where: { id: { in: [...new Set(songs.map((s) => s.audioId))] } },
      select: { id: true, url: true },
    });
    const addressOf = new Map(library.map((audio) => [audio.id, audio.url]));
    const libraryUrls = new Set(
      songs
        .filter((song) => addressOf.get(song.audioId) === song.fileUrl)
        .map((song) => song.fileUrl),
    );
    // A file both a library song and an own clip shows stays checked.
    const ownClips = new Set(
      this.studioClips(state)
        .filter((clip) => !clip.audioId && clip.fileUrl)
        .map((clip) => clip.fileUrl as string),
    );
    return urls.filter((url) => !libraryUrls.has(url) || ownClips.has(url));
  }

  /** The clips of a studio project that name a song of the audio library. */
  private collectLibrarySongs(
    state: unknown,
  ): { audioId: string; fileUrl: string }[] {
    return this.studioClips(state).flatMap((clip) =>
      clip.type === 'audio' &&
      typeof clip.audioId === 'string' &&
      typeof clip.fileUrl === 'string'
        ? [{ audioId: clip.audioId, fileUrl: clip.fileUrl }]
        : [],
    );
  }

  private studioClips(state: unknown): StudioClip[] {
    if (
      !state ||
      typeof state !== 'object' ||
      (state as { version?: number }).version !== 3
    ) {
      return [];
    }
    const tracks = (
      state as { studio?: { tracks?: { clips?: StudioClip[] }[] } }
    ).studio?.tracks;
    return (tracks ?? []).flatMap((track) => track.clips ?? []);
  }

  private collectStudioMediaUrls(state: unknown): string[] {
    if (
      !state ||
      typeof state !== 'object' ||
      (state as { version?: number }).version !== 3
    ) {
      return [];
    }
    const studio = (
      state as {
        studio?: {
          tracks?: { clips?: { type?: string; fileUrl?: string }[] }[];
        };
      }
    ).studio;
    if (!studio?.tracks) return [];

    const urls = new Set<string>();
    for (const track of studio.tracks) {
      for (const clip of track.clips || []) {
        if (clip.type === 'text' || !clip.fileUrl) continue;
        if (
          clip.fileUrl.startsWith('blob:') ||
          clip.fileUrl.startsWith('data:')
        ) {
          continue;
        }
        urls.add(clip.fileUrl);
      }
    }
    return [...urls];
  }

  async remove(profileId: string, id: string) {
    const edit = await this.findOne(profileId, id);

    // Its files are kept 30 days, readable by their owner only, then erased.
    // They are settled with the deletion: if that fails,
    // the project stays, so its files are never left public.
    await this.prisma.$transaction(async (tx) => {
      await tx.editProject.delete({ where: { id: edit.id } });
      await this.uploadsService.releaseContentFiles(
        await this.ownFilesOf(edit.state, edit.mediaUrl),
        tx,
      );
    }, DELETION_TRANSACTION);

    return { success: true };
  }

  private async assertCaptionsEnabled() {
    const flag = await this.prisma.featureFlag.findUnique({
      where: { key: CAPTIONS_FLAG },
    });
    if (flag && !flag.isEnabled) {
      throw AppException.Forbidden(
        ErrorCode.FEATURE_DISABLED,
        'AI captions are temporarily disabled',
      );
    }
  }

  /**
   * The file of a clip, only among those the ownership check reads: a text
   * has none, and one still on the device is not here.
   */
  private findClipMediaUrl(state: unknown, clipId: string): string | null {
    const files = new Set(this.collectStudioMediaUrls(state));
    const clip = this.studioClips(state).find(
      (one) =>
        one.id === clipId &&
        one.type !== 'text' &&
        !!one.fileUrl &&
        files.has(one.fileUrl),
    );
    return clip?.fileUrl ?? null;
  }

  async startCaptions(profileId: string, editId: string, clipId: string) {
    await this.assertCaptionsEnabled();
    if (!this.aiService.isConfigured()) {
      throw new NestHttpException(
        {
          errorCode: ErrorCode.AI_SERVICE_UNAVAILABLE,
          message: 'AI transcription is not configured',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const edit = await this.findOne(profileId, editId);
    const mediaUrl = this.findClipMediaUrl(edit.state, clipId);

    if (!mediaUrl) {
      throw AppException.BadRequest(
        ErrorCode.EDIT_CLIP_NOT_FOUND,
        'Clip not found or media is not uploaded yet',
      );
    }
    // Asked again before the file is read: the project was saved earlier.
    await this.storedFiles.assertOwnedBy(
      profileId,
      (await this.ownFilesOf(edit.state)).filter((url) => url === mediaUrl),
    );

    const job = await this.aiQueue.add(
      'transcribe-edit-clip',
      { profileId, editId, clipId, mediaUrl },
      { attempts: 2, removeOnComplete: 100, removeOnFail: 50 },
    );

    return { jobId: String(job.id), status: 'queued' };
  }

  async getCaptionsJob(profileId: string, editId: string, jobId: string) {
    await this.findOne(profileId, editId);
    const job = await this.aiQueue.getJob(jobId);
    if (!job) {
      throw AppException.NotFound(
        ErrorCode.NOT_FOUND,
        'Captions job not found',
      );
    }

    const data = job.data as { profileId?: string; editId?: string };
    if (data.profileId !== profileId || data.editId !== editId) {
      throw AppException.Forbidden(
        ErrorCode.FORBIDDEN_ACCESS,
        'Not allowed to view this job',
      );
    }

    const state = await job.getState();
    if (state === 'completed') {
      return {
        status: 'completed',
        segments: (job.returnvalue as { segments?: unknown })?.segments || [],
      };
    }
    if (state === 'failed') {
      return {
        status: 'failed',
        error: job.failedReason || 'Transcription failed',
      };
    }
    return { status: state };
  }
}
