import { ErrorCode } from '@circlesfera/shared';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { FRAME_COVER_IMAGE_EXTENSIONS } from '../../common/constants/post-media.constants.js';
import { QUEUE_NAMES } from '../../common/constants/queue-policy.constants.js';
import { AppException } from '../../common/errors/app.exception.js';
import { mediaInputPath } from '../../common/utils/media-duration.util.js';
import { OutboxService } from '../../outbox/outbox.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StoredFilesService } from '../../uploads/services/stored-files.service.js';
import { UploadsService } from '../../uploads/uploads.service.js';

const IMAGE_ADDRESS = new RegExp(
  `\\.(${FRAME_COVER_IMAGE_EXTENSIONS.join('|')})$`,
  'i',
);

/**
 * The cover of a frame, chosen by its author: a moment of the frame's own
 * video, whose image is made in the background (until it is ready the frame
 * keeps the cover it had), or an image the author uploaded. Choosing one
 * clears the other. A cover image left behind stays its author's file.
 *
 * A choice is written with `db`, the transaction of the change it is part of
 * when there is one: what follows from a new cover happens with it or not at
 * all.
 */
type Db = Prisma.TransactionClient;

/** The job of the video queue that makes the image of a chosen moment. */
export const FRAME_COVER_JOB = 'cover';

@Injectable()
export class FrameCoverService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(UploadsService) private readonly uploads: UploadsService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
  ) {}

  // The video a cover can be taken from: only a frame has one to choose.
  private async videoOf(postId: string, db: Db) {
    const post = await db.post.findUnique({
      where: { id: postId },
      select: {
        type: true,
        profileId: true,
        media: {
          where: { type: 'video' },
          orderBy: { order: 'asc' },
          take: 1,
          select: { id: true, mediaId: true, url: true },
        },
      },
    });
    const video = post?.type === 'FRAME' ? post.media[0] : undefined;
    if (!post || !video) {
      throw new BadRequestException('Only a frame has a cover to choose');
    }
    return { ...video, profileId: post.profileId };
  }

  /**
   * Records the chosen moment and, with it, that its image has to be made.
   * The answer sends that at once, when the change is written: made earlier,
   * the image would be of the moment before. Refused for a video this server
   * may not read, whose image would never be made: such a frame can still be
   * given an image as its cover.
   */
  async choose(
    postId: string,
    coverTimeMs: number,
    db: Db = this.prisma,
  ): Promise<() => void> {
    const video = await this.videoOf(postId, db);
    if (mediaInputPath(video.url, (u) => this.uploads.ownsUrl(u)) === null) {
      throw new BadRequestException('POST_MEDIA_NOT_OURS');
    }
    await db.postMedia.update({
      where: { id: video.id },
      data: { coverTimeMs, coverImageUrl: null },
    });
    await this.outbox.enqueue(db, {
      queueName: QUEUE_NAMES.VIDEO_TRANSCODING,
      eventName: FRAME_COVER_JOB,
      payload: { postMediaId: video.id },
    });
    return () => this.outbox.triggerImmediatePublish();
  }

  /**
   * Refuses an image that cannot be a frame's cover: a file of another
   * storage, a file that is not a picture, or one the Profile did not upload.
   */
  async assertImage(profileId: string, url: string): Promise<void> {
    if (!this.uploads.ownsUrl(url) || !IMAGE_ADDRESS.test(url)) {
      throw AppException.BadRequest(ErrorCode.FRAME_COVER_IMAGE_INVALID);
    }
    await this.storedFiles.assertOwnedBy(profileId, [url]);
  }

  /** As assertImage, for a post there already is: it must be a frame. */
  async assertImageFor(postId: string, url: string): Promise<void> {
    const { profileId } = await this.videoOf(postId, this.prisma);
    await this.assertImage(profileId, url);
  }

  /**
   * Records an image the author uploaded as the cover, in place at once. The
   * image was accepted before (assertImage, assertImageFor), and before the
   * transaction opened: whose the file is is asked outside it.
   */
  async chooseImage(
    postId: string,
    url: string,
    db: Db = this.prisma,
  ): Promise<void> {
    const video = await this.videoOf(postId, db);
    // A moment chosen before is dropped: its image, if still being made, is
    // not written over this one.
    await db.postMedia.update({
      where: { id: video.id },
      data: { coverImageUrl: url, thumbnailUrl: url, coverTimeMs: null },
    });
    if (video.mediaId) {
      await db.media.updateMany({
        where: { id: video.mediaId },
        data: { thumbnailUrl: url },
      });
    }
  }
}
