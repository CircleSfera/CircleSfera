import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception.js';
import { isBlockedEitherWay } from '../common/policies/block.policy.js';
import {
  NOT_REMOVED,
  SHOWN_STORY_STATUSES,
} from '../common/policies/removed-content.policy.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import type { CreateHighlightDto } from './dto/create-highlight.dto.js';
import type { UpdateHighlightDto } from './dto/update-highlight.dto.js';

// The stories of a highlight are its Profile's own. One removed by moderation
// is kept for six months and shown in no highlight, its author's included;
// one hidden or still to be published is shown to its author only.
const shownStories = (ownerProfileId: string, asOwner: boolean) => ({
  story: {
    ...NOT_REMOVED,
    profileId: ownerProfileId,
    ...(asOwner
      ? {}
      : {
          moderationStatus: SHOWN_STORY_STATUSES,
          scheduledStatus: 'PUBLISHED' as const,
        }),
  },
});

// Service for story highlights: permanent curated groups of expired stories.
@Injectable()
export class HighlightsService {
  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(StoredFilesService)
    private readonly storedFiles: StoredFilesService,
  ) {}

  // Create a new highlight from selected stories.
  // Param profileId: The owner's profile ID
  // Param createHighlightDto: Title, coverUrl, and story IDs
  async create(profileId: string, createHighlightDto: CreateHighlightDto) {
    const { title, storyIds } = createHighlightDto;
    const coverUrl = this.coverFile(createHighlightDto.coverUrl);
    // Only the sending Profile's own stored files can be attached.
    await this.storedFiles.assertOwnedBy(profileId, [coverUrl]);
    const ownStoryIds = await this.ownStories(profileId, storyIds);

    const highlight = await this.prisma.highlight.create({
      data: {
        profileId,
        title,
        coverUrl,
        stories: {
          create: ownStoryIds.map((storyId) => ({
            story: { connect: { id: storyId } },
          })),
        },
      },
      include: {
        stories: {
          where: shownStories(profileId, true),
          include: {
            story: true,
          },
        },
      },
    });

    return highlight;
  }

  // The cover is the address of a story, which may have been saved with this
  // server's own host: it is taken, checked and saved as the file it is.
  private coverFile(coverUrl: string | undefined) {
    return coverUrl && this.storedFiles.asStored(coverUrl);
  }

  // Of the stories named, the Profile's own, each once and in their order.
  // One removed or deleted since they were chosen is left out, as anyone
  // else's is; none left of those named is refused.
  private async ownStories(
    profileId: string,
    storyIds: string[],
  ): Promise<string[]> {
    if (storyIds.length === 0) return [];
    const rows = await this.prisma.story.findMany({
      where: { ...NOT_REMOVED, id: { in: storyIds }, profileId },
      select: { id: true },
    });
    if (rows.length === 0) {
      throw AppException.NotFound(ErrorCode.STORY_NOT_FOUND, 'Story not found');
    }
    const own = new Set(rows.map((row) => row.id));
    return [...new Set(storyIds)].filter((id) => own.has(id));
  }

  // List all highlights for a profile, ordered by creation date descending.
  // Param profileId: The owner's profile ID
  // Param viewerProfileId: The viewer's Profile
  async findAll(profileId: string, viewerProfileId: string) {
    const access = await this.resolveViewerAccess(profileId, viewerProfileId);
    if (!access.canView) return [];

    const highlights = await this.prisma.highlight.findMany({
      where: { profileId },
      include: {
        stories: {
          where: shownStories(profileId, profileId === viewerProfileId),
          include: {
            story: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    // One with nothing for the viewer is its owner's to see only.
    return highlights
      .map((h) => ({
        ...h,
        stories: h.stories.filter(
          (hs) => access.seesCloseFriends || !hs.story.isCloseFriendsOnly,
        ),
      }))
      .filter((h) => profileId === viewerProfileId || h.stories.length > 0);
  }

  // Get a single highlight by ID, with its stories.
  // Param id: The highlight ID
  // Throws NotFoundException if highlight not found
  async findOne(id: string, viewerProfileId: string) {
    const found = await this.prisma.highlight.findUnique({
      where: { id },
      select: { profileId: true },
    });
    const access = found
      ? await this.resolveViewerAccess(found.profileId, viewerProfileId)
      : null;
    if (!found || !access?.canView) {
      throw AppException.NotFound(
        ErrorCode.HIGHLIGHT_NOT_FOUND,
        'Highlight not found',
      );
    }

    const highlight = await this.prisma.highlight.findUnique({
      where: { id },
      include: {
        profile: { select: PUBLIC_PROFILE_SELECT },
        stories: {
          where: shownStories(
            found.profileId,
            found.profileId === viewerProfileId,
          ),
          include: {
            story: true,
          },
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    const stories = (highlight?.stories ?? []).filter(
      (hs) => access.seesCloseFriends || !hs.story.isCloseFriendsOnly,
    );
    // One with nothing for the viewer is its owner's to see only.
    if (
      !highlight ||
      (stories.length === 0 && found.profileId !== viewerProfileId)
    ) {
      throw AppException.NotFound(
        ErrorCode.HIGHLIGHT_NOT_FOUND,
        'Highlight not found',
      );
    }

    return { ...highlight, stories };
  }

  // Highlights follow the owner's story audience: hidden across a
  // block, followers-only for private accounts, and close-friends-only
  // stories only for the owner's close friends.
  private async resolveViewerAccess(
    ownerProfileId: string,
    viewerProfileId: string,
  ): Promise<{ canView: boolean; seesCloseFriends: boolean }> {
    if (viewerProfileId === ownerProfileId) {
      return { canView: true, seesCloseFriends: true };
    }
    if (
      await isBlockedEitherWay(this.prisma, viewerProfileId, ownerProfileId)
    ) {
      return { canView: false, seesCloseFriends: false };
    }

    const owner = await this.prisma.profile.findUnique({
      where: { id: ownerProfileId },
      select: { privacyLevel: true },
    });
    const isPrivate = owner?.privacyLevel === 'PRIVATE';

    const [follow, closeFriend] = await Promise.all([
      this.prisma.follow.findUnique({
        where: {
          followerId_followingId: {
            followerId: viewerProfileId,
            followingId: ownerProfileId,
          },
        },
        select: { status: true },
      }),
      this.prisma.closeFriend.findUnique({
        where: {
          profileId_friendId: {
            profileId: ownerProfileId,
            friendId: viewerProfileId,
          },
        },
        select: { id: true },
      }),
    ]);

    if (isPrivate && follow?.status !== 'ACCEPTED') {
      return { canView: false, seesCloseFriends: false };
    }
    return { canView: true, seesCloseFriends: closeFriend !== null };
  }

  // Update a highlight (title, cover, or stories).
  // Param id: Highlight ID
  // Param profileId: Owner's profile ID
  // Param updateHighlightDto: New data
  async update(
    id: string,
    profileId: string,
    updateHighlightDto: UpdateHighlightDto,
  ) {
    const { title, storyIds } = updateHighlightDto;
    let { coverUrl } = updateHighlightDto;

    const existing = await this.prisma.highlight.findFirst({
      where: { id, profileId },
    });
    // A new cover must be the Profile's own stored file; the one it has is
    // sent back as it is.
    if (existing && coverUrl !== existing.coverUrl) {
      coverUrl = this.coverFile(coverUrl);
      await this.storedFiles.assertOwnedBy(profileId, [coverUrl]);
    }

    if (!existing) {
      throw AppException.NotFound(
        ErrorCode.HIGHLIGHT_NOT_FOUND,
        'Highlight not found or you do not have permission',
      );
    }
    const ownStoryIds =
      storyIds && (await this.ownStories(profileId, storyIds));

    return this.prisma.highlight.update({
      where: { id },
      data: {
        title,
        coverUrl,
        ...(ownStoryIds && {
          stories: {
            deleteMany: {},
            create: ownStoryIds.map((storyId) => ({
              story: { connect: { id: storyId } },
            })),
          },
        }),
      },
      include: {
        stories: {
          where: shownStories(profileId, true),
          include: {
            story: true,
          },
        },
      },
    });
  }

  // Delete a highlight owned by the profile.
  // Param id: The highlight ID
  // Param profileId: The requesting profile ID (for ownership check)
  // Throws NotFoundException if highlight not found or not owned
  async remove(id: string, profileId: string) {
    const highlight = await this.prisma.highlight.findFirst({
      where: { id, profileId },
    });

    if (!highlight) {
      throw AppException.NotFound(
        ErrorCode.HIGHLIGHT_NOT_FOUND,
        'Highlight not found or you do not have permission',
      );
    }

    return this.prisma.highlight.delete({
      where: { id },
    });
  }
}
