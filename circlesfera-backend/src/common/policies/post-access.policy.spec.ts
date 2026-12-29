import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Visibility } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { assertCanAccessPost } from './post-access.policy.js';

// The rule is shared and takes an optional viewer. With no viewer there is
// no follow to read, so a private account's post and a followers-only post
// stay closed.
describe('assertCanAccessPost with no viewer', () => {
  const post = {
    id: 'p-1',
    profileId: 'author',
    visibility: Visibility.PUBLIC,
    moderationStatus: 'VISIBLE',
    deletedAt: null,
    turnOffComments: false,
    profile: { privacyLevel: Visibility.PUBLIC },
  };
  const reader = () => ({
    user: { findMany: vi.fn().mockResolvedValue([]) },
    block: { findFirst: vi.fn() },
    follow: { findUnique: vi.fn() },
  });

  it('opens a public post of a public account', async () => {
    const db = reader();
    await expect(assertCanAccessPost(db as never, post, null)).resolves.toBe(
      post,
    );
    expect(db.follow.findUnique).not.toHaveBeenCalled();
  });

  it('closes a post scheduled for later to everyone but its author', async () => {
    const scheduled = { ...post, scheduledStatus: 'SCHEDULED' as const };
    await expect(
      assertCanAccessPost(reader() as never, scheduled, null),
    ).rejects.toThrow(new NotFoundException('Post not found'));
    await expect(
      assertCanAccessPost(reader() as never, scheduled, 'author'),
    ).resolves.toBe(scheduled);
  });

  it('closes a post of a private account, without reading any follow', async () => {
    const db = reader();
    await expect(
      assertCanAccessPost(
        db as never,
        { ...post, profile: { privacyLevel: Visibility.PRIVATE } },
        undefined,
      ),
    ).rejects.toThrow(new ForbiddenException('This account is private'));
    expect(db.follow.findUnique).not.toHaveBeenCalled();
  });

  it('closes a followers-only post, without reading any follow', async () => {
    const db = reader();
    await expect(
      assertCanAccessPost(
        db as never,
        { ...post, visibility: Visibility.FOLLOWERS },
        null,
      ),
    ).rejects.toThrow(
      new ForbiddenException('This post is for followers only'),
    );
    expect(db.follow.findUnique).not.toHaveBeenCalled();
  });
});
