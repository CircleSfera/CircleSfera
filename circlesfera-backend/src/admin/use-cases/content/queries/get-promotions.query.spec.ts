import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GetPromotionsQuery } from './get-promotions.query.js';

describe('GetPromotionsQuery of the staff', () => {
  const prisma = {
    promotion: { findMany: vi.fn(), count: vi.fn() },
    post: { findUnique: vi.fn() },
    story: { findUnique: vi.fn() },
  };
  const query = new GetPromotionsQuery(prisma as never);
  const targetOf = async (targetType: string) => {
    prisma.promotion.findMany.mockResolvedValue([
      { id: 'promo-1', targetType, targetId: 'target-1', user: null },
    ]);
    prisma.promotion.count.mockResolvedValue(1);
    return (await query.execute()).data[0].target;
  };

  beforeEach(() => vi.resetAllMocks());

  it('shows what a promoted story shows where it shows that of a post', async () => {
    const story = {
      id: 'target-1',
      mediaType: 'video',
      url: 'https://cdn.example/1.mp4',
      standardUrl: 'https://cdn.example/1.m3u8',
      thumbnailUrl: 'https://cdn.example/1.jpg',
    };
    prisma.story.findUnique.mockResolvedValue(story);
    expect(await targetOf('STORY')).toEqual({
      ...story,
      media: [
        {
          type: 'video',
          url: 'https://cdn.example/1.mp4',
          standardUrl: 'https://cdn.example/1.m3u8',
          thumbnailUrl: 'https://cdn.example/1.jpg',
        },
      ],
    });
    expect(prisma.post.findUnique).not.toHaveBeenCalled();
  });

  it('has nothing to show of a story that is erased', async () => {
    prisma.story.findUnique.mockResolvedValue(null);
    expect(await targetOf('STORY')).toBeNull();
  });

  it('gives a post with what it shows', async () => {
    const post = { id: 'target-1', media: [{ url: 'https://cdn.example/1' }] };
    prisma.post.findUnique.mockResolvedValue(post);
    expect(await targetOf('POST')).toEqual(post);
  });
});
