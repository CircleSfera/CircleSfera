import * as path from 'node:path';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  FollowStatus,
  type ProfileMemberRole,
  ReportStatus,
  type ScheduledPostStatus,
  Visibility,
} from '@prisma/client';
import { ownServerHosts } from '../common/config/origin.config.js';
import { LOCAL_UPLOAD_URL } from '../common/constants/local-upload.constants.js';
import { isBlockedEitherWay } from '../common/policies/block.policy.js';
import { isRemoved } from '../common/policies/removed-content.policy.js';
import {
  canSeeStory,
  couldSeeStory,
  isAuthorOnlyStory,
  openStories,
  STORY_ACCESS_SELECT,
  type StoryAudience,
} from '../common/policies/story-access.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isFileAreaOpen, type MemberFileArea } from '../team/member-files.js';
import { EDIT_CLIP_ADDRESSES } from '../uploads/services/media-references.service.js';
import {
  STREAM_FOLDER_FILE,
  StoredFilesService,
  VIDEO_EXTENSIONS,
} from '../uploads/services/stored-files.service.js';
import { uploadAddressHere } from '../uploads/services/upload-address.js';

interface PostLikeAccess {
  profileId: string;
  visibility: Visibility;
  profile?: { privacyLevel?: Visibility } | null;
  moderationStatus?: string;
}

// What decides whose a comment is to see within its post.
interface CommentAccess {
  profileId: string;
  moderationStatus?: string;
  hiddenByWords?: boolean;
  awaitingApproval?: boolean;
}

// Kept back from others by the author of the post: their hidden words, or a
// restricted Profile that waits for their approval.
function isKeptBack(comment?: CommentAccess | null): boolean {
  return !!comment && (!!comment.hiddenByWords || !!comment.awaitingApproval);
}

interface MessageAccess {
  id: string;
  conversationId: string;
  senderId: string;
}

// What one row that names a file says of it: whose it is, and whether it lets
// the viewer have it. A story of someone else goes with its row.
interface RowDecision {
  ownerId: string;
  granted: boolean;
  story?: StoryAudience;
  // Of what the Profile keeps to itself (a message, a collection, a draft, a
  // recording): whether that area is open to the team member who acts as it.
  // Closed, the row is no reason to show them the file.
  openToMember?: boolean;
}

/**
 * Determines whether a request with a session may have a media file served
 * from `/uploads/`.
 *
 * Content needs an account, its files too: a request with neither a
 * person's session (its cookie, or a grant in the file's address that the
 * session asked for) nor a staff session is refused before it gets here
 * (MediaController), so no file is served to someone signed out, whatever
 * the rules below say. A viewer of null is a staff session of the staff
 * sites, which carries no person's session: it gets what any session gets,
 * and a file of removed content when it moderates content.
 *
 * Every content-owning table that stores user-uploaded media (PostMedia,
 * Story, Message, Comment, Collection) is checked in parallel for a URL
 * match. A file that matches none of them (an avatar, a cover, ...) is
 * served to any session — this is the deliberate default, not an
 * oversight, so keep it that way when adding new content types: add an
 * explicit branch above the fallback, never rely on the fallback to
 * "cover" a new protected content type.
 *
 * Only files kept on this server's own disk are asked about here: those of
 * another storage are served by it, from its own host. So a row names a file
 * only when its address is that of the file here: as the storage writes it,
 * or with one of this server's hosts, as older rows have it, or a file of the
 * video's stream folder. One that merely holds the name of the file, as an
 * address of another host may, neither opens nor closes a file something else
 * is known to use. When nothing is, such rows decide it, each as if it named
 * the file: it is not one with no known use, which any session is served.
 *
 * Decision matrix, for a request with a session (Post/Comment, Comment
 * inherits its parent Post's policy):
 * ┌─────────────────────────┬───────────────────────────────────────────────┐
 * │ Condition               │ Allowed?                                     │
 * ├─────────────────────────┼───────────────────────────────────────────────┤
 * │ No session at all       │ No, whatever the file (MediaController)      │
 * │ No matching content     │ Yes (avatars, covers, etc.)                  │
 * │ Post is PUBLIC          │ Yes, unless its account is private           │
 * │ Post author == viewer   │ Yes                                          │
 * │ Private account's post  │ Only if viewer follows the author            │
 * │ Post is FOLLOWERS-only  │ Only if viewer follows the author            │
 * │ Post is PRIVATE         │ No: its author only                          │
 * └─────────────────────────┴───────────────────────────────────────────────┘
 *
 * Across a block, in either direction, nothing of a post or story is served.
 *
 * Story: whoever may see the story itself (canSeeStory): once it has ended,
 * its author, and others while a highlight of its author holds it. One closed
 * only by its end does not close a file its author still shows elsewhere (a
 * post, another story, the cover of a highlight). Staff who moderate content
 * see one for everyone, one held for them and one reported, ended or not.
 *
 * Hidden by moderation: the files of a post, story or comment are its
 * author's, and those of staff who moderate content, who also see what is
 * flagged for them.
 *
 * Message (DM/group chat attachments): requires the viewer to be an active
 * (non-"deleted for me") Participant of the conversation.
 *
 * Collection: owner-only -- there is no shared/public collection viewing
 * feature in the API today.
 *
 * Studio draft: its media is its author's only.
 *
 * Kept private only while no other use shows it: a group's photo
 * (Conversation.avatarUrl) is its members' only, as its messages are (a
 * member who left or was removed no longer has it), and a clip a studio
 * draft keeps in its state is the draft's author's only. A file a content
 * row above names is decided by that row instead, and one a Profile shows
 * as its picture or cover, or a highlight as its cover, stays public, as a
 * track of the audio library does.
 *
 * A post, story or comment removed by moderation is kept for its appeal and
 * shown to nobody, its author included: its files are for staff who
 * moderate content only (`isStaff`), and a comment's go with its post.
 *
 * A post or story its author deleted waits in their Recently deleted, and a
 * post they archived is in their archive, and one scheduled for later waits
 * for its hour: its files are its author's only,
 * and so are those of the comments on such a post.

 * Reported and not settled yet: staff who moderate content see the files of a
 * post whoever it is for, and staff who moderate lives those of a post a
 * reported live was shared as. Without them the report cannot be judged. Not
 * while its author has it archived or deleted: it is nobody else's then.
 *
 * Live recording: its host's only. Shared, it is a post and is decided as
 * one. That of a broadcast staff ended is for staff who moderate lives only.
 *
 * A team member acting as the Profile never has more than the Profile itself,
 * and of that, what their role opens (MEMBER_FILE_ACCESS): what only the
 * Profile sees of its own is for the roles that manage its content, and its
 * conversations, collections, studio drafts and unshared recordings are closed
 * to all of them. A collection or a draft that names a file something else
 * shows them is left out. A message or an unshared recording never is (a
 * recording that is shared is no longer named as one). A file nothing names
 * is refused, unless it is one of the Profile waiting to be published that
 * the member, or the server for them, put there.
 * Nor can a member make something of a file closed to them, which would open
 * it or a copy of it: mayMemberUse, asked wherever a file is attached.
 */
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

/** What a file only staff see belongs to: each has its own permission. */
type StaffArea = 'content' | 'live';

// The name of a video's stream folder: the UUID of the video file.
export const STREAM_FOLDER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The first segment of a file served with a grant in its address
// (/uploads/g/<token>/<path>). Only the grant's own check decides such an
// address: no stored file lives under it.
export const GRANT_PREFIX = 'g';

// A segment at least this long is left out of a log line: a grant is
// longer, however its address spells it, and is never written to a log.
const LOGGED_SEGMENT_MAX = 100;

/**
 * An address of a stored file as it may be written to a log: any segment
 * long enough to hold a grant is replaced by "-".
 */
export function loggableUploadUri(uri: string): string {
  return uri
    .split('/')
    .map((segment) => (segment.length >= LOGGED_SEGMENT_MAX ? '-' : segment))
    .join('/');
}

// A control character (a line break, NUL, DEL, ...) or half of a UTF-16
// surrogate pair: no stored file is named with one. Nginx's patterns read a
// line break at the end of an address as its end, and a lone surrogate
// cannot be written back into an address.
function hasUnnameableCharacter(path: string): boolean {
  for (const character of path) {
    const point = character.codePointAt(0) ?? 0;
    if (
      point < 0x20 ||
      point === 0x7f ||
      (point >= 0xd800 && point <= 0xdfff)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The address of a stored file as the database rows hold it, without
 * `/uploads/`, or null when the address is not written that way.
 *
 * Nginx passes the raw, undecoded $request_uri (including any query
 * string/fragment) via X-Original-URI, but resolves the file it serves from
 * the decoded, query-stripped path. Matching rows against the raw string
 * would let a crafted suffix (`?x=1`, stray percent-encoding, ...) miss
 * every ownership lookup and fall through to the public-asset default while
 * Nginx still serves the real (protected) file underneath, so the path is
 * normalised the way Nginx's own path resolution would.
 */
export function canonicalUploadPath(
  uri: string,
  logger?: Pick<Logger, 'warn'>,
): string | null {
  let pathOnly = uri.split(/[?#]/, 1)[0] ?? '';
  try {
    pathOnly = decodeURIComponent(pathOnly);
  } catch {
    logger?.warn(
      `Malformed percent-encoding in upload path: ${loggableUploadUri(uri)}`,
    );
    return null;
  }

  // Handles both "/uploads/foo/bar.jpg" and "foo/bar.jpg".
  const normalised = pathOnly.replace(/^\/uploads\//, '');
  // Only a canonical path is looked up: Nginx resolves "./", "%2e/", "//"
  // and the like before it serves the file, but the database rows hold the
  // canonical address, so any other spelling would match no row and fall
  // through to the public-asset default while the protected file is served.
  // Nor is a path with a character no file is named with: Nginx may read
  // the address without it and serve the file it names.
  const segments = normalised.split('/');
  if (
    !normalised ||
    normalised.includes('\\') ||
    hasUnnameableCharacter(normalised) ||
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..',
    )
  ) {
    logger?.warn(
      `Rejected non-canonical upload path: ${loggableUploadUri(uri)}`,
    );
    return null;
  }
  return normalised;
}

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

@Injectable()
export class MediaAuthService {
  private readonly logger = new Logger(MediaAuthService.name);
  // The hosts whose addresses of a file are this server's.
  private readonly ownHosts: ReadonlySet<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storedFiles: StoredFilesService,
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
  private naming(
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
   * Whether a team member may make something of the file an address names: a
   * post, a story, a picture, a Frame put together from it. Only what they
   * may open themselves: of a file closed to them they would get a copy, or a
   * use that shows it. An address that names no file here is not a file's.
   */
  async mayMemberUse(
    address: string,
    member: {
      userId: string;
      profileId: string;
      memberRole: ProfileMemberRole;
    },
  ): Promise<boolean> {
    const file = uploadAddressHere(address, this.ownHosts);
    if (file === null) return true;
    const path = canonicalUploadPath(file, this.logger);
    return (
      path !== null &&
      (await this.isPathAllowed(
        path,
        member.userId,
        member.profileId,
        undefined,
        member.memberRole,
      ))
    );
  }

  /**
   * Check whether `viewerProfileId` (null for a staff session with no
   * person's session) is allowed to access the file at the given upload
   * path. Called for a request with a session only.
   *
   * `memberRole` is the role of a session acting as a Profile the person
   * works on as a team member: then `viewerProfileId` is that Profile, and
   * `viewerUserId` the member, never its owner.
   *
   * @returns `true` if access is granted, `false` if denied.
   */
  async isAccessAllowed(
    uploadPath: string,
    viewerUserId: string | null,
    viewerProfileId: string | null,
    isStaff: (what: StaffArea) => Promise<boolean> = () =>
      Promise.resolve(false),
    memberRole: ProfileMemberRole | null = null,
  ): Promise<boolean> {
    // Normalised before ever touching the database (canonicalUploadPath).
    const canonical = canonicalUploadPath(uploadPath, this.logger);
    if (canonical === null) {
      return false;
    }
    return this.isPathAllowed(
      canonical,
      viewerUserId,
      viewerProfileId,
      isStaff,
      memberRole,
    );
  }

  /**
   * As isAccessAllowed, for a path canonicalUploadPath already returned:
   * it is not decoded again.
   */
  async isPathAllowed(
    uploadPath: string,
    viewerUserId: string | null,
    viewerProfileId: string | null,
    isStaff: (what: StaffArea) => Promise<boolean> = () =>
      Promise.resolve(false),
    memberRole: ProfileMemberRole | null = null,
  ): Promise<boolean> {
    const normalised = uploadPath;
    const may = (area: MemberFileArea) => isFileAreaOpen(memberRole, area);
    if (!may('shown')) return false;

    // An address of the grant form is decided by the grant's own check
    // only: Nginx serves it from the path after the grant, which no row
    // lookup here would see.
    if (normalised.split('/', 1)[0] === GRANT_PREFIX) {
      this.logger.warn(
        `Grant address outside the grant check: ${loggableUploadUri(uploadPath)}`,
      );
      return false;
    }

    // Direct access to GDPR export artifacts or private archives via static media path is forbidden
    if (normalised.startsWith('exports/')) {
      this.logger.warn(
        `Direct static access to export artifact denied: ${uploadPath}`,
      );
      return false;
    }

    // A file a content deletion left detached is its owner's only, until a
    // saved row uses it again or the erasure deletes it: checked first, so
    // that the deny wins. A file of a video's stream folder
    // (<uuid>/master.m3u8, its segments, its cover) goes with the video.
    const [first, ...inFolder] = normalised.split('/');
    const candidates =
      inFolder.length > 0
        ? VIDEO_EXTENSIONS.map((ext) => `/uploads/${first}.${ext}`)
        : [`/uploads/${normalised}`];
    if (
      !(await this.storedFiles.areReadableBy(
        candidates,
        may('authorOnly') ? viewerProfileId : null,
      ))
    ) {
      this.logger.debug(`Access denied — detached file: ${uploadPath}`);
      return false;
    }

    // No row names a segment: a file of a stream folder is matched by the
    // folder, and gets the access of the content that holds the video.
    const isOfStream = inFolder.length > 0 && STREAM_FOLDER.test(first);
    const needles = isOfStream ? [`${first}/`, `${first}.`] : [normalised];
    const address = `/uploads/${normalised}`;
    const names = this.naming(address, isOfStream ? first : null);
    const videoName = path.posix.parse(normalised).name;
    const recordingFolder =
      inFolder.length === 0 && STREAM_FOLDER.test(videoName)
        ? `${videoName}/`
        : null;
    const matchOn = <Column extends string>(...columns: Column[]) =>
      holding(needles, ...columns);
    const urlMatch = matchOn('url', 'standardUrl', 'thumbnailUrl');

    const found = await Promise.all([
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

    // The query finds the rows that hold the name of the file; those that
    // name this very file are the ones that decide. Usually that is one row
    // of one table. When there are more, each of them must let the viewer
    // have the file: one that does never opens what another keeps closed.
    let postMedia = found[0].filter(names);
    let story = found[1].filter(names);
    let message = found[2].filter(names);
    let comment = found[3].filter(names);
    let collection = found[4].filter(names);
    let editProject = found[5].filter(names);
    let liveStream = found[6].filter(
      this.naming(
        address,
        isOfStream ? first : recordingFolder ? videoName : null,
      ),
    );
    const named =
      postMedia.length +
      story.length +
      message.length +
      comment.length +
      collection.length +
      editProject.length +
      liveStream.length;
    // Only rows with its name in another form, and no other use known: they
    // decide, so that the file is not taken for one nobody keeps private.
    // Nothing of it is known to be open to a team member.
    if (
      named === 0 &&
      found.some((rows) => rows.length > 0) &&
      !(await this.hasOtherUse(needles, names, candidates))
    ) {
      if (memberRole !== null) return false;
      [
        postMedia,
        story,
        message,
        comment,
        collection,
        editProject,
        liveStream,
      ] = found;
    }

    // A draft that starts with a song of the audio library names the
    // library's file, which is no file of the draft's author.
    if (editProject.length > 0) {
      const songs = await this.prisma.audio.findMany({
        where: { url: { in: editProject.map((draft) => draft.mediaUrl) } },
        select: { url: true },
      });
      const library = new Set(songs.map((song) => song.url));
      editProject = editProject.filter((draft) => !library.has(draft.mediaUrl));
    }

    // A file of removed content: staff who moderate content may see it,
    // nobody else. The other rows naming the file are still checked.
    const removedPostMedia = postMedia.filter((media) => isRemoved(media.post));
    const removedStories = story.filter((item) => isRemoved(item));
    const removedComments = comment.filter(
      (item) =>
        isRemoved(item) ||
        isRemoved(item.post) ||
        (!!item.parent && isRemoved(item.parent)),
    );
    const endedByStaff = liveStream.filter((item) => item.endedByStaff);
    if (endedByStaff.length > 0) {
      if (!(await isStaff('live'))) {
        this.logger.debug(
          `A live ended by staff, not for this viewer: ${uploadPath}`,
        );
        return false;
      }
      liveStream = liveStream.filter((item) => !item.endedByStaff);
    }
    if (
      removedPostMedia.length + removedStories.length + removedComments.length >
      0
    ) {
      if (!(await isStaff('content'))) {
        this.logger.debug(
          `Removed content, not for this viewer: ${uploadPath}`,
        );
        return false;
      }
      postMedia = postMedia.filter(
        (media) => !removedPostMedia.includes(media),
      );
      story = story.filter((item) => !removedStories.includes(item));
      comment = comment.filter((item) => !removedComments.includes(item));
    }
    // Named only by what staff were just let see.
    if (
      endedByStaff.length +
        removedPostMedia.length +
        removedStories.length +
        removedComments.length >
        0 &&
      postMedia.length +
        story.length +
        message.length +
        comment.length +
        collection.length +
        editProject.length +
        liveStream.length ===
        0
    ) {
      return true;
    }

    // Every row below must still let the viewer have the file: this says
    // only that what shows it is a post, a story or a comment.
    const namedByContent = postMedia.length + story.length + comment.length > 0;

    // A file of a post or story its author deleted: theirs only, while it
    // waits in their Recently deleted; a post they archived likewise, while
    // it is in their archive, and one scheduled for later until it is
    // published. The other rows naming the file are still checked.
    // Staff who moderate content still see one scheduled for later: the
    // automatic checks may ask them to look at it.
    const staffSeeScheduled =
      [...postMedia, ...comment].some(
        (item) => item.post.scheduledStatus === 'SCHEDULED',
      ) && (await isStaff('content'));
    const ownersOnly = (post: {
      deletedAt: Date | null;
      archivedAt: Date | null;
      scheduledStatus: ScheduledPostStatus;
    }) =>
      !!post.deletedAt ||
      !!post.archivedAt ||
      (post.scheduledStatus === 'SCHEDULED' && !staffSeeScheduled);
    const deletedPostMedia = postMedia.filter((media) =>
      ownersOnly(media.post),
    );
    const deletedStories = story.filter((item) => item.deletedAt);
    const deletedComments = comment.filter((item) => ownersOnly(item.post));
    const deletedOwners = [
      ...deletedPostMedia.map((media) => media.post.profileId),
      ...deletedStories.map((item) => item.profileId),
      ...deletedComments.map((item) => item.post.profileId),
    ];
    if (deletedOwners.length > 0) {
      if (
        !may('authorOnly') ||
        deletedOwners.some((owner) => owner !== viewerProfileId)
      ) {
        this.logger.debug(
          `Deleted content, not for this viewer: ${uploadPath}`,
        );
        return false;
      }
      postMedia = postMedia.filter(
        (media) => !deletedPostMedia.includes(media),
      );
      story = story.filter((item) => !deletedStories.includes(item));
      comment = comment.filter((item) => !deletedComments.includes(item));
    }

    // A post, a story or a comment that only its author sees is so for the
    // roles that may, when it is a team member who acts as the author.
    const checkPost = async (post: PostLikeAccess) =>
      (post.moderationStatus !== 'HIDDEN' || may('authorOnly')) &&
      (await this.checkPostAccess(post, viewerUserId, viewerProfileId));
    const checkStory = async (item: StoryAudience) =>
      !!viewerUserId &&
      !!viewerProfileId &&
      (await canSeeStory(this.prisma, item, viewerProfileId)) &&
      (may('authorOnly') || !(await isAuthorOnlyStory(this.prisma, item)));
    const ofProfile = (rows: string[], area: MemberFileArea) =>
      rows.map(async (ownerId) => ({
        ownerId,
        granted: ownerId === viewerProfileId,
        openToMember: may(area),
      }));
    const accessChecks: Promise<RowDecision>[] = [
      ...postMedia.map(async (media) => ({
        ownerId: media.post.profileId,
        granted:
          (await checkPost(media.post)) ||
          (await this.isHeldForStaff(media.post, isStaff)) ||
          (await this.isReportedToStaff('POST', media.postId, isStaff)),
      })),
      ...story.map(async (item) => ({
        ownerId: item.profileId,
        // One of the viewer's own is never closed to them only by its end.
        story: item.profileId === viewerProfileId ? undefined : item,
        granted:
          (await checkStory(item)) ||
          (await this.isStoryForStaff(item, isStaff)),
      })),
      ...message.map(async (item) => ({
        ownerId: item.senderId,
        openToMember: may('messages'),
        granted:
          may('messages') &&
          (await this.checkMessageAccess(item, viewerProfileId)),
      })),
      ...comment.map(async (item) => ({
        ownerId: item.profileId,
        granted:
          (((may(this.areaOf(item)) &&
            this.isCommentShownTo(item, viewerProfileId)) ||
            (await isStaff('content'))) &&
            (await checkPost(item.post))) ||
          (await this.isHeldForStaff(item, isStaff)) ||
          (await this.isHeldForStaff(item.parent ?? {}, isStaff)) ||
          (await this.isHeldForStaff(item.post, isStaff)) ||
          (await this.isReportedToStaff('COMMENT', item.id, isStaff)),
      })),
      ...ofProfile(
        collection.map((item) => item.profileId),
        'collections',
      ),
      ...ofProfile(
        editProject.map((item) => item.profileId),
        'drafts',
      ),
      ...liveStream.map(async (item) => ({
        ownerId: item.hostId,
        openToMember: may('recordings'),
        granted: may('recordings') && item.hostId === viewerProfileId,
      })),
    ];

    if (accessChecks.length > 0) {
      const decisions = await Promise.all(accessChecks);
      const results = await Promise.all(
        decisions.map(
          ({ granted, story: ended }) =>
            granted ||
            (!!ended &&
              !!viewerUserId &&
              !!viewerProfileId &&
              this.isShownElsewhere(
                ended,
                decisions,
                address,
                viewerProfileId,
              )),
        ),
      );
      const allowed =
        results.every(Boolean) &&
        // To a team member only if something open to them shows this very
        // file: a collection or a draft closed to them proves nothing.
        (memberRole === null ||
          namedByContent ||
          decisions.some((row) => row.openToMember) ||
          (await this.isPictureOrMusic([normalised], this.naming(address))));
      if (!allowed) {
        this.logger.debug(
          `Access denied — at least one matched owner rejected: ${uploadPath}`,
        );
      }
      return allowed;
    }

    // Not to a team member: only what is known to be open to them.
    if (memberRole !== null) {
      return (
        namedByContent ||
        (await this.isPictureOrMusic([normalised], this.naming(address))) ||
        (may('uploaded') &&
          (await this.isWaitingToBePublished(
            candidates,
            viewerUserId,
            viewerProfileId,
          )))
      );
    }

    // No content row names the file (an avatar, a cover): served to any
    // session, unless its only uses are private ones.
    return this.checkPrivateUses(needles, names, candidates, viewerProfileId);
  }

  /**
   * Whether any session is shown the file by something that is no post, story
   * or comment: the picture or the cover of a Profile, the cover of a
   * highlight, or a track of the music posts play. Of the rows that hold one
   * of the `needles`, only those that name the file (`names`) say so.
   */
  private async isPictureOrMusic(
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
  private async isWaitingToBePublished(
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
  private async isShownElsewhere(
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

  /**
   * A file no content row names is served to any session, unless its uses
   * are only a group's photo or a clip of a studio draft: then it is the
   * group's members' or the draft's author's. A Profile's picture or cover, a
   * highlight's cover, or a track of the audio library a draft plays, is a use
   * any session sees and keeps it so.
   */
  private async checkPrivateUses(
    needles: string[],
    names: (row: object) => boolean,
    candidates: string[],
    viewerProfileId: string | null,
  ): Promise<boolean> {
    const [groups, drafts] = await this.privateUses(candidates);
    if (groups.length + drafts.length === 0) return true;
    if (await this.isPictureOrMusic(needles, names)) return true;

    const results = await Promise.all([
      ...groups.map((group) => this.isMember(group.id, viewerProfileId)),
      ...drafts.map((draft) =>
        Promise.resolve(draft.profileId === viewerProfileId),
      ),
    ]);
    return results.every(Boolean);
  }

  // Whether something that is no row of content uses the file: a group, a clip
  // of a studio draft, a picture, a cover or a track of the audio library.
  private async hasOtherUse(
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
  private privateUses(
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

  // What a comment is for a team member: hidden by moderation, kept back by
  // the author of the post, or shown to all. A reply is as the comment it
  // answers.
  private areaOf(
    comment: CommentAccess & { parent?: CommentAccess | null },
  ): MemberFileArea {
    const both = [comment, comment.parent];
    if (both.some((one) => one?.moderationStatus === 'HIDDEN')) {
      return 'authorOnly';
    }
    return both.some(isKeptBack) ? 'heldComments' : 'shown';
  }

  // Whether the viewer is staff with an open report of the post to judge, or
  // of the live it was shared from.
  private async isReportedToStaff(
    targetType: 'POST' | 'STORY' | 'COMMENT',
    targetId: string,
    isStaff: (what: StaffArea) => Promise<boolean>,
  ): Promise<boolean> {
    const open = {
      status: { in: [ReportStatus.PENDING, ReportStatus.REVIEWING] },
    };
    if (await isStaff('content')) {
      const report = await this.prisma.report.findFirst({
        where: { targetType, targetId, ...open },
        select: { id: true },
      });
      if (report) return true;
    }
    if (targetType !== 'POST' || !(await isStaff('live'))) return false;
    const live = await this.prisma.liveStream.findUnique({
      where: { postId: targetId },
      select: { id: true },
    });
    if (!live) return false;
    const report = await this.prisma.report.findFirst({
      where: { targetType: 'LIVE', targetId: live.id, ...open },
      select: { id: true },
    });
    return !!report;
  }

  // One hidden by moderation, or a reply under one, is its writer's only. One
  // the post's author keeps back (their hidden words, a restricted Profile) is
  // its writer's and theirs, as a reply under one is.
  private isCommentShownTo(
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

  // Hidden by moderation, or flagged for staff to look at: those who moderate
  // content see it whoever it is for, or they could not decide on it.
  private async isHeldForStaff(
    content: { moderationStatus?: string | null },
    isStaff: (what: StaffArea) => Promise<boolean>,
  ): Promise<boolean> {
    return (
      (content.moderationStatus === 'HIDDEN' ||
        content.moderationStatus === 'FLAGGED') &&
      (await isStaff('content'))
    );
  }

  // A published story staff who moderate content may see: one for everyone,
  // one held for them, or one reported.
  private async isStoryForStaff(
    story: StoryAudience,
    isStaff: (what: StaffArea) => Promise<boolean>,
  ): Promise<boolean> {
    if (story.scheduledStatus === 'SCHEDULED' || !(await isStaff('content'))) {
      return false;
    }
    const forEveryone =
      !story.isCloseFriendsOnly &&
      story.profile?.privacyLevel !== Visibility.PRIVATE;
    return (
      forEveryone ||
      (await this.isHeldForStaff(story, isStaff)) ||
      this.isReportedToStaff('STORY', story.id, isStaff)
    );
  }

  private async checkPostAccess(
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

  // A member of the conversation who has not deleted it for themselves:
  // leaving or being removed deletes the membership.
  private async isMember(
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

  private async checkMessageAccess(
    message: MessageAccess,
    viewerProfileId: string | null,
  ): Promise<boolean> {
    if (!(await this.isMember(message.conversationId, viewerProfileId))) {
      return false;
    }

    return true;
  }
}
