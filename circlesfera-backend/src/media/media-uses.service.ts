import * as path from 'node:path';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ownServerHosts } from '../common/config/origin.config.js';
import { LOCAL_UPLOAD_URL } from '../common/constants/local-upload.constants.js';
import {
  couldSeeStory,
  openStories,
  STORY_ACCESS_SELECT,
  type StoryAudience,
} from '../common/policies/story-access.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EDIT_CLIP_ADDRESSES } from '../uploads/services/media-references.service.js';
import { STREAM_FOLDER_FILE } from '../uploads/services/stored-files.service.js';
import { uploadAddressHere } from '../uploads/services/upload-address.js';
import type { RowDecision } from './file-access.js';

// What a post's access is decided on, its moderation included.
const POST_ACCESS_SELECT = {
  profileId: true,
  visibility: true,
  moderationStatus: true,
  deletedAt: true,
  archivedAt: true,
  scheduledStatus: true,
  profile: { select: { privacyLevel: true } },
} as const;

// The rows with one of these texts in one of the columns.
const holding = <Column extends string>(
  needles: string[],
  ...columns: Column[]
) => ({
  OR: columns.flatMap((column) =>
    needles.map(
      (needle) =>
        ({ [column]: { contains: needle } }) as {
          [Name in Column]?: { contains: string };
        },
    ),
  ),
});

// What uses a file: the rows that name it, of content or of anything else.
@Injectable()
export class MediaUsesService {
  // The hosts whose addresses of a file are this server's.
  readonly ownHosts: ReadonlySet<string>;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(ConfigService)
    config?: ConfigService,
  ) {
    this.ownHosts = ownServerHosts(config);
  }

  /**
   * Whether a row names the file at this address here, and not only an
   * address that holds its name. Given a video, any of its files does: the
   * video itself, or one of its stream folder.
   */
  naming(
    address: string,
    video: string | null = null,
  ): (row: object) => boolean {
    const isOfVideo = (named: string) =>
      STREAM_FOLDER_FILE.exec(named)?.[1] === video ||
      (LOCAL_UPLOAD_URL.test(named) && path.posix.parse(named).name === video);
    return (row) =>
      Object.values(row).some((value) => {
        const named = uploadAddressHere(value, this.ownHosts);
        return (
          named !== null &&
          (named === address || (video !== null && isOfVideo(named)))
        );
      });
  }

  /**
   * The rows of content that hold the name of a file, one list per kind. They
   * may name another file with it: `naming` says which name this one.
   */
  rowsHolding(needles: string[], recordingFolder: string | null) {
    const matchOn = <Column extends string>(...columns: Column[]) =>
      holding(needles, ...columns);
    const urlMatch = matchOn('url', 'standardUrl', 'thumbnailUrl');

    return Promise.all([
      this.prisma.postMedia.findMany({
        where: urlMatch,
        select: {
          url: true,
          standardUrl: true,
          thumbnailUrl: true,
          postId: true,
          post: { select: POST_ACCESS_SELECT },
        },
      }),
      // A story's painted layer is the story's as much as its picture.
      this.prisma.story.findMany({
        where: matchOn('url', 'standardUrl', 'thumbnailUrl', 'overlayUrl'),
        select: {
          ...STORY_ACCESS_SELECT,
          url: true,
          standardUrl: true,
          thumbnailUrl: true,
          overlayUrl: true,
        },
      }),
      // A voice note is the message's: personal data, for its conversation.
      this.prisma.message.findMany({
        where: matchOn('url', 'standardUrl', 'thumbnailUrl', 'voiceUrl'),
        select: {
          url: true,
          standardUrl: true,
          thumbnailUrl: true,
          voiceUrl: true,
          id: true,
          conversationId: true,
          senderId: true,
        },
      }),
      this.prisma.comment.findMany({
        where: matchOn('url', 'standardUrl', 'thumbnailUrl', 'voiceUrl'),
        select: {
          url: true,
          standardUrl: true,
          thumbnailUrl: true,
          voiceUrl: true,
          id: true,
          postId: true,
          profileId: true,
          moderationStatus: true,
          hiddenByWords: true,
          awaitingApproval: true,
          // A reply is shown as the comment it answers is.
          parent: {
            select: {
              profileId: true,
              moderationStatus: true,
              hiddenByWords: true,
              awaitingApproval: true,
            },
          },
          post: { select: POST_ACCESS_SELECT },
        },
      }),
      this.prisma.collection.findMany({
        where: matchOn('coverUrl', 'standardUrl', 'thumbnailUrl'),
        select: {
          coverUrl: true,
          standardUrl: true,
          thumbnailUrl: true,
          profileId: true,
        },
      }),
      // A draft's media is its author's only.
      this.prisma.editProject.findMany({
        where: matchOn('mediaUrl'),
        select: { profileId: true, mediaUrl: true },
      }),
      // The recording of a broadcast. Its row names the folder of its pieces
      // only: the same recording as one video is found by it.
      this.prisma.liveStream.findMany({
        where: holding(
          recordingFolder ? [...needles, recordingFolder] : needles,
          'hlsUrl',
          'replayUrl',
          'thumbnailUrl',
        ),
        select: {
          hlsUrl: true,
          replayUrl: true,
          thumbnailUrl: true,
          hostId: true,
          endedByStaff: true,
        },
      }),
    ]);
  }

  /**
   * Whether any session is shown the file by something that is no post, story
   * or comment: the picture or the cover of a Profile, the cover of a
   * highlight, or a track of the music posts play. Of the rows that hold one
   * of the `needles`, only those that name the file (`names`) say so.
   */
  async isPictureOrMusic(
    needles: string[],
    names: (row: object) => boolean,
  ): Promise<boolean> {
    const uses = await Promise.all([
      this.prisma.profile.findMany({
        where: holding(
          needles,
          'avatar',
          'standardUrl',
          'thumbnailUrl',
          'cover',
          'coverStandardUrl',
          'coverThumbnailUrl',
        ),
        select: {
          avatar: true,
          standardUrl: true,
          thumbnailUrl: true,
          cover: true,
          coverStandardUrl: true,
          coverThumbnailUrl: true,
        },
      }),
      this.prisma.highlight.findMany({
        where: holding(needles, 'coverUrl'),
        select: { coverUrl: true },
      }),
      this.prisma.audio.findMany({
        where: holding(needles, 'url', 'thumbnailUrl'),
        select: { url: true, thumbnailUrl: true },
      }),
    ]);
    return uses.flat().some(names);
  }

  /**
   * Whether a file is one a team member put there to publish, and nothing
   * uses it yet: recorded for the Profile they act as and uploaded by them, or
   * made by the server at their request (a Frame put together from its clips).
   * One the owner or another member uploaded is not: it may be for a message.
   * Nor is one nobody is known to have uploaded, or one a deletion left
   * behind: what it was for is not known.
   */
  async isWaitingToBePublished(
    candidates: string[],
    memberUserId: string | null,
    profileId: string | null,
  ): Promise<boolean> {
    if (!memberUserId || !profileId) return false;
    const [file, [groups, drafts]] = await Promise.all([
      this.prisma.storedFile.findFirst({
        where: {
          key: { in: candidates },
          profileId,
          detachedAt: null,
          uploadedById: memberUserId,
        },
        select: { key: true },
      }),
      this.privateUses(candidates),
    ]);
    return !!file && groups.length + drafts.length === 0;
  }

  /**
   * Whether a story that refuses its file is left out of the decision: it is
   * closed to the viewer only because it ended, and its author still shows
   * the same file somewhere the viewer may see (a post, another story, the
   * cover of a highlight). A story closed for any other reason never is.
   */
  async isShownElsewhere(
    story: StoryAudience,
    decisions: RowDecision[],
    address: string,
    viewerProfileId: string,
  ): Promise<boolean> {
    if (!(await couldSeeStory(this.prisma, story, viewerProfileId))) {
      return false;
    }
    if (
      decisions.some((row) => row.granted && row.ownerId === story.profileId)
    ) {
      return true;
    }
    // By its exact address: a cover opens its own file and never the video
    // it was taken from. A highlight is shown to whoever sees one of its
    // stories.
    const highlights = await this.prisma.highlight.findMany({
      where: {
        profileId: story.profileId,
        coverUrl: { endsWith: address },
      },
      select: { coverUrl: true, stories: { select: { storyId: true } } },
    });
    const held = highlights
      .filter(
        ({ coverUrl }) =>
          coverUrl && uploadAddressHere(coverUrl, this.ownHosts) === address,
      )
      .flatMap(({ stories }) => stories.map(({ storyId }) => storyId));
    return (await openStories(this.prisma, viewerProfileId, held)).size > 0;
  }

  // Whether something that is no row of content uses the file: a group, a clip
  // of a studio draft, a picture, a cover or a track of the audio library.
  async hasOtherUse(
    needles: string[],
    names: (row: object) => boolean,
    candidates: string[],
  ): Promise<boolean> {
    const [groups, drafts] = await this.privateUses(candidates);
    return (
      groups.length + drafts.length > 0 ||
      (await this.isPictureOrMusic(needles, names))
    );
  }

  // The groups whose photo the file is, and the studio drafts with a clip of
  // it.
  privateUses(
    candidates: string[],
  ): Promise<[Array<{ id: string }>, Array<{ profileId: string }>]> {
    return Promise.all([
      // By exact address, in this storage's own form: the only form whose
      // owner a group's photo was checked against. Another host's address
      // never names a file here.
      this.prisma.conversation.findMany({
        where: { avatarUrl: { in: candidates } },
        select: { id: true },
      }),
      // By the clip's exact address, through the index of clip addresses:
      // only clips the studio checked as the author's own files are read.
      this.prisma.$queryRaw<Array<{ profileId: string }>>`
        SELECT DISTINCT e."profileId"
        FROM "edit_projects" e
        WHERE ${EDIT_CLIP_ADDRESSES} ?| ${candidates}::text[]`,
    ]);
  }
}
