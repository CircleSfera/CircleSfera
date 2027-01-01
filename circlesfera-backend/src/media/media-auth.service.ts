import * as path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type ProfileMemberRole,
  type ScheduledPostStatus,
} from '@prisma/client';
import { isRemoved } from '../common/policies/removed-content.policy.js';
import {
  canSeeStory,
  isAuthorOnlyStory,
  type StoryAudience,
} from '../common/policies/story-access.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isFileAreaOpen, type MemberFileArea } from '../team/member-files.js';
import {
  StoredFilesService,
  VIDEO_EXTENSIONS,
} from '../uploads/services/stored-files.service.js';
import { uploadAddressHere } from '../uploads/services/upload-address.js';
import {
  type PostLikeAccess,
  type RowDecision,
  type StaffArea,
} from './file-access.js';
import { MediaStaffAccess } from './media-staff-access.js';
import { MediaUsesService } from './media-uses.service.js';
import { MediaViewerAccess } from './media-viewer-access.js';
import {
  canonicalUploadPath,
  GRANT_PREFIX,
  loggableUploadUri,
  STREAM_FOLDER,
} from './upload-path.js';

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
 *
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
@Injectable()
export class MediaAuthService {
  private readonly logger = new Logger(MediaAuthService.name);

  constructor(
    @Inject(MediaUsesService) private readonly uses: MediaUsesService,
    @Inject(MediaViewerAccess) private readonly viewers: MediaViewerAccess,
    @Inject(MediaStaffAccess) private readonly staff: MediaStaffAccess,
    private readonly prisma: PrismaService,
    private readonly storedFiles: StoredFilesService,
  ) {}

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
    const file = uploadAddressHere(address, this.uses.ownHosts);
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
    const names = this.uses.naming(address, isOfStream ? first : null);
    const videoName = path.posix.parse(normalised).name;
    const recordingFolder =
      inFolder.length === 0 && STREAM_FOLDER.test(videoName)
        ? `${videoName}/`
        : null;

    const found = await this.uses.rowsHolding(needles, recordingFolder);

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
      this.uses.naming(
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
      !(await this.uses.hasOtherUse(needles, names, candidates))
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
      (await this.viewers.checkPostAccess(post, viewerUserId, viewerProfileId));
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
          (await this.staff.isHeldForStaff(media.post, isStaff)) ||
          (await this.staff.isReportedToStaff('POST', media.postId, isStaff)),
      })),
      ...story.map(async (item) => ({
        ownerId: item.profileId,
        // One of the viewer's own is never closed to them only by its end.
        story: item.profileId === viewerProfileId ? undefined : item,
        granted:
          (await checkStory(item)) ||
          (await this.staff.isStoryForStaff(item, isStaff)),
      })),
      ...message.map(async (item) => ({
        ownerId: item.senderId,
        openToMember: may('messages'),
        granted:
          may('messages') &&
          (await this.viewers.checkMessageAccess(item, viewerProfileId)),
      })),
      ...comment.map(async (item) => ({
        ownerId: item.profileId,
        granted:
          (((may(this.viewers.areaOf(item)) &&
            this.viewers.isCommentShownTo(item, viewerProfileId)) ||
            (await isStaff('content'))) &&
            (await checkPost(item.post))) ||
          (await this.staff.isHeldForStaff(item, isStaff)) ||
          (await this.staff.isHeldForStaff(item.parent ?? {}, isStaff)) ||
          (await this.staff.isHeldForStaff(item.post, isStaff)) ||
          (await this.staff.isReportedToStaff('COMMENT', item.id, isStaff)),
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
              this.uses.isShownElsewhere(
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
          (await this.uses.isPictureOrMusic(
            [normalised],
            this.uses.naming(address),
          )));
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
        (await this.uses.isPictureOrMusic(
          [normalised],
          this.uses.naming(address),
        )) ||
        (may('uploaded') &&
          (await this.uses.isWaitingToBePublished(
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
    const [groups, drafts] = await this.uses.privateUses(candidates);
    if (groups.length + drafts.length === 0) return true;
    if (await this.uses.isPictureOrMusic(needles, names)) return true;

    const results = await Promise.all([
      ...groups.map((group) =>
        this.viewers.isMember(group.id, viewerProfileId),
      ),
      ...drafts.map((draft) =>
        Promise.resolve(draft.profileId === viewerProfileId),
      ),
    ]);
    return results.every(Boolean);
  }
}
