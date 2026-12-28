import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertCanAccessPost } from '../common/policies/post-access.policy.js';
import { PostWhyService } from './post-why.service.js';

vi.mock('../common/policies/post-access.policy.js', () => ({
  assertCanAccessPost: vi.fn(),
}));

const OLD = new Date(Date.now() - 10 * 86_400_000);

describe('PostWhyService', () => {
  const prisma = {
    post: { findUnique: vi.fn() },
    follow: { findMany: vi.fn() },
    closeFriend: { findUnique: vi.fn() },
    like: { findMany: vi.fn() },
    promotionView: { findFirst: vi.fn() },
    platformSubscription: { findMany: vi.fn() },
    profile: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
  };
  const service = new PostWhyService(prisma as never);
  const post = (over: Record<string, unknown> = {}) => ({
    id: 'post-1',
    profileId: 'author',
    visibility: 'PUBLIC',
    createdAt: OLD,
    performanceScore: 0,
    profile: { username: 'ana' },
    collaborator: null,
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertCanAccessPost).mockResolvedValue({} as never);
    prisma.post.findUnique.mockResolvedValue(post());
    prisma.follow.findMany.mockResolvedValue([]);
    prisma.closeFriend.findUnique.mockResolvedValue(null);
    prisma.like.findMany.mockResolvedValue([]);
    prisma.promotionView.findFirst.mockResolvedValue(null);
    prisma.platformSubscription.findMany.mockResolvedValue([]);
    prisma.profile.findUnique.mockResolvedValue(null);
    prisma.$queryRaw.mockResolvedValue([]);
  });

  const codes = async (viewer: string) =>
    (await service.why('post-1', viewer)).reasons.map((r) => r.code);

  it.each([
    [new NotFoundException()],
    [new ForbiddenException('This account is private')],
  ])('answers not found for a post the viewer cannot see (%s)', async (err) => {
    vi.mocked(assertCanAccessPost).mockRejectedValue(err);

    await expect(service.why('post-1', 'viewer')).rejects.toMatchObject({
      errorCode: 'POST_NOT_FOUND',
    });
    expect(prisma.post.findUnique).not.toHaveBeenCalled();
  });

  it('passes on any other failure of the access check', async () => {
    vi.mocked(assertCanAccessPost).mockRejectedValue(new Error('db down'));

    await expect(service.why('post-1', 'viewer')).rejects.toThrow('db down');
  });

  it('answers not found when the post is gone after the check', async () => {
    prisma.post.findUnique.mockResolvedValue(null);

    await expect(service.why('post-1', 'viewer')).rejects.toMatchObject({
      errorCode: 'POST_NOT_FOUND',
    });
  });

  it("says it is the viewer's own post", async () => {
    expect(await codes('author')).toEqual(['own']);
    expect(prisma.like.findMany).not.toHaveBeenCalled();
  });

  it('names the author the viewer follows, or has among their close friends', async () => {
    prisma.follow.findMany.mockResolvedValue([{ followingId: 'author' }]);
    expect((await service.why('post-1', 'viewer')).reasons).toEqual([
      { code: 'following', username: 'ana' },
    ]);
    // A request still waiting is no follow.
    expect(prisma.follow.findMany).toHaveBeenCalledWith({
      where: {
        followerId: 'viewer',
        followingId: { in: ['author'] },
        status: 'ACCEPTED',
      },
      select: { followingId: true },
    });

    // The stronger of the two is the one it is ranked by.
    prisma.closeFriend.findUnique.mockResolvedValue({ id: 'cf-1' });
    expect((await service.why('post-1', 'viewer')).reasons).toEqual([
      { code: 'close_friend', username: 'ana' },
    ]);
  });

  it('never tells a team member whom the Profile has as close friends', async () => {
    prisma.follow.findMany.mockResolvedValue([{ followingId: 'author' }]);
    prisma.closeFriend.findUnique.mockResolvedValue({ id: 'cf-1' });
    expect(
      (await service.why('post-1', 'viewer', { isMember: true })).reasons,
    ).toEqual([{ code: 'following', username: 'ana' }]);
    expect(prisma.closeFriend.findUnique).not.toHaveBeenCalled();
  });

  it('names a co-author after what For You ranks the post by', async () => {
    prisma.post.findUnique.mockResolvedValue(
      post({
        performanceScore: 21,
        collaborator: {
          status: 'ACCEPTED',
          profileId: 'co-author',
          profile: { username: 'ben' },
        },
      }),
    );
    prisma.follow.findMany.mockResolvedValue([{ followingId: 'co-author' }]);
    expect(await codes('viewer')).toEqual(['popular', 'following']);
  });

  it.each([
    ['ACCEPTED', [{ code: 'following', username: 'ben' }]],
    ['PENDING', []],
  ])(
    'names the co-author the viewer follows once they accepted (%s)',
    async (status, expected) => {
      prisma.post.findUnique.mockResolvedValue(
        post({
          collaborator: {
            status,
            profileId: 'co-author',
            profile: { username: 'ben' },
          },
        }),
      );
      prisma.follow.findMany.mockResolvedValue([{ followingId: 'co-author' }]);

      expect((await service.why('post-1', 'viewer')).reasons).toEqual(expected);
    },
  );

  it('says the post is like what the viewer likes, measured as For You does', async () => {
    prisma.like.findMany.mockResolvedValue([{ postId: 'liked-1' }]);
    const measured = (rows: object[]) =>
      prisma.$queryRaw
        .mockResolvedValueOnce([{ taste: '[0.5]' }])
        .mockResolvedValueOnce(rows);

    measured([{ similarity: 0.8 }]);
    expect(await codes('viewer')).toEqual(['similar_content']);
    // Their likes but the one of this post, which For You no longer ranks.
    expect(prisma.like.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId: 'viewer', postId: { not: 'post-1' } },
      }),
    );

    measured([{ similarity: 0.5 }]);
    expect(await codes('viewer')).toEqual([]);
    // The post has no description to compare.
    measured([]);
    expect(await codes('viewer')).toEqual([]);
  });

  it('says of one of the Frames only what puts them in order', async () => {
    prisma.follow.findMany.mockResolvedValue([{ followingId: 'author' }]);
    prisma.post.findUnique.mockResolvedValue(
      post({ performanceScore: 21, createdAt: new Date() }),
    );
    const inFrames = async (viewer: string) =>
      (await service.why('post-1', viewer, { place: 'FRAMES' })).reasons.map(
        ({ code }) => code,
      );

    expect(await inFrames('viewer')).toEqual(['newest_first']);
    expect(await inFrames('author')).toEqual(['own', 'newest_first']);
    // Promotions are given in the feed, never in Frames.
    expect(prisma.promotionView.findFirst).not.toHaveBeenCalled();
  });

  it('says popular and new from the post itself', async () => {
    prisma.post.findUnique.mockResolvedValue(
      post({ performanceScore: 21, createdAt: new Date() }),
    );

    expect(await codes('viewer')).toEqual(['popular', 'new']);
  });

  it('explains a promotion the feed gave this person, with who paid and where', async () => {
    prisma.profile.findUnique.mockResolvedValue({ userId: 'viewer-user' });
    prisma.promotionView.findFirst.mockResolvedValue({
      promotion: { countries: 'ES,PT', languages: ['es'] },
    });

    const { reasons } = await service.why('post-1', 'viewer');

    expect(reasons).toContainEqual({
      code: 'promoted',
      username: 'ana',
      countries: ['ES', 'PT'],
      languages: ['es'],
    });
    // Of this post, and shown to the person who asks.
    expect(prisma.promotionView.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'viewer-user',
          promotion: { targetType: 'POST', targetId: 'post-1' },
        }),
      }),
    );
  });

  it('says no country for a promotion aimed everywhere', async () => {
    prisma.profile.findUnique.mockResolvedValue({ userId: 'viewer-user' });
    prisma.promotionView.findFirst.mockResolvedValue({
      promotion: { countries: null, languages: [] },
    });

    const { reasons } = await service.why('post-1', 'viewer');

    expect(reasons).toContainEqual({
      code: 'promoted',
      username: 'ana',
      countries: [],
      languages: [],
    });
  });

  it('never says "promoted" to a Profile whose plan has no promoted posts', async () => {
    prisma.profile.findUnique.mockResolvedValue({ userId: 'viewer-user' });
    prisma.promotionView.findFirst.mockResolvedValue({
      promotion: { countries: null, languages: [] },
    });
    prisma.platformSubscription.findMany.mockResolvedValue([
      { plan: { features: ['no_promoted_content'] } },
    ]);
    expect(await codes('viewer')).not.toContain('promoted');
  });

  it('never says "promoted" to someone the feed gave no promotion of it', async () => {
    prisma.profile.findUnique.mockResolvedValue({ userId: 'viewer-user' });
    expect(await codes('viewer')).not.toContain('promoted');
  });
});
