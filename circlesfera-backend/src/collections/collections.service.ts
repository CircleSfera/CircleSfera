import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  loadViewerContent,
  shouldBlur,
} from '../common/content/viewer-content.js';
import { AppException } from '../common/errors/app.exception.js';
import { accessiblePostsWhere } from '../common/policies/post-access.policy.js';
import { LISTED_POST } from '../common/policies/removed-content.policy.js';
import { PrismaService } from '../prisma/prisma.service.js';

// Service for bookmark collections (CRUD). Each collection groups bookmarked posts
// And auto-derives a cover image from the first bookmark.
@Injectable()
export class CollectionsService {
  constructor(@Inject(PrismaService) private prisma: PrismaService) {}

  // The saved posts the Profile may still open, as in the list of all saved.
  private async shownBookmarks(
    profileId: string,
  ): Promise<Prisma.BookmarkWhereInput> {
    return {
      post: {
        AND: [LISTED_POST, await accessiblePostsWhere(this.prisma, profileId)],
      },
    };
  }

  // Create a new bookmark collection.
  // Param profileId: The owner's profile ID
  // Param data: Name and optional description
  async create(
    profileId: string,
    data: { name: string; description?: string },
  ): Promise<any> {
    const description = data.description?.trim() || null;
    return await this.prisma.collection.create({
      data: {
        profileId,
        name: data.name.trim(),
        description,
      },
    });
  }

  // List all collections for a profile with bookmark counts and auto-derived cover URLs.
  // Param profileId: The owner's profile ID
  async findAll(profileId: string) {
    const shown = await this.shownBookmarks(profileId);
    const content = await loadViewerContent(this.prisma, profileId);
    // The cover is the latest saved post; with none there is no cover, nor
    // with one the viewer sees blurred.
    const collections = await this.prisma.collection.findMany({
      where: { profileId },
      include: {
        // Saved posts that moderation removed are kept for their appeal,
        // shown nowhere: not the cover, not counted.
        bookmarks: {
          where: shown,
          take: 1,
          orderBy: { createdAt: 'desc' },
          include: {
            post: {
              select: {
                profileId: true,
                contentRating: true,
                media: { orderBy: { order: 'asc' }, take: 1 },
              },
            },
          },
        },
        _count: {
          select: { bookmarks: { where: shown } },
        },
      },
    });

    return collections.map((c) => {
      const { bookmarks, ...collection } = c;
      const latest = bookmarks[0]?.post;
      const first =
        latest && !shouldBlur(latest, content, profileId)
          ? latest.media[0]
          : undefined;
      // A video's own file is not a picture: its cover is.
      const picture =
        first?.type === 'video'
          ? first.thumbnailUrl
          : (first?.standardUrl ?? first?.url);

      return { ...collection, coverUrl: c.coverUrl ?? picture ?? null };
    });
  }

  // Get a single collection with all its bookmarked posts.
  // Param profileId: The requesting profile ID (for ownership check)
  // Param id: The collection ID
  async findOne(profileId: string, id: string): Promise<any> {
    const shown = await this.shownBookmarks(profileId);
    const collection = await this.prisma.collection.findUnique({
      where: { id },
      include: {
        bookmarks: {
          where: shown,
          include: {
            post: true,
          },
        },
      },
    });

    if (!collection)
      throw AppException.NotFound(
        ErrorCode.COLLECTION_NOT_FOUND,
        'Collection not found',
      );
    if (collection.profileId !== profileId)
      throw AppException.Forbidden(ErrorCode.FORBIDDEN_ACCESS, 'Access denied');

    return collection;
  }

  // Update a collection name and optional description.
  // Param profileId: The requesting profile ID (for ownership check)
  // Param id: The collection ID
  // Param data: New name and optional description
  async update(
    profileId: string,
    id: string,
    data: { name: string; description?: string },
  ): Promise<any> {
    const collection = await this.prisma.collection.findUnique({
      where: { id },
    });

    if (!collection)
      throw AppException.NotFound(
        ErrorCode.COLLECTION_NOT_FOUND,
        'Collection not found',
      );
    if (collection.profileId !== profileId)
      throw AppException.Forbidden(ErrorCode.FORBIDDEN_ACCESS, 'Access denied');

    const patch: { name: string; description?: string | null } = {
      name: data.name.trim(),
    };
    if (data.description !== undefined) {
      patch.description = data.description.trim() || null;
    }

    return await this.prisma.collection.update({
      where: { id },
      data: patch,
    });
  }

  // Delete a collection (bookmarks are unaffected).
  // Param profileId: The requesting profile ID (for ownership check)
  // Param id: The collection ID
  async delete(profileId: string, id: string): Promise<any> {
    const collection = await this.prisma.collection.findUnique({
      where: { id },
    });

    if (!collection)
      throw AppException.NotFound(
        ErrorCode.COLLECTION_NOT_FOUND,
        'Collection not found',
      );
    if (collection.profileId !== profileId)
      throw AppException.Forbidden(ErrorCode.FORBIDDEN_ACCESS, 'Access denied');

    return await this.prisma.collection.delete({
      where: { id },
    });
  }
}
