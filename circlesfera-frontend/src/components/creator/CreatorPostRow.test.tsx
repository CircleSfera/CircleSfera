import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CreatorPost } from '../../services/creator.service';
import CreatorPostRow from './CreatorPostRow';

const shown = (type: string) => {
  const post = {
    id: 'post-1',
    caption: 'A walk by the river',
    type: type === 'video' ? 'FRAME' : 'POST',
    views: 3,
    performanceScore: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    media: [{ url: `/uploads/river.${type}`, type }],
    _count: { likes: 1, comments: 0, bookmarks: 0 },
  } satisfies CreatorPost;
  return render(
    <CreatorPostRow post={post} onOpen={vi.fn()} onPromote={vi.fn()} />,
  ).container;
};

describe('CreatorPostRow', () => {
  it('draws a video by its first frame, never as a picture', () => {
    const row = shown('video');
    expect(row.querySelector('video')).toHaveAttribute(
      'src',
      '/uploads/river.video',
    );
    expect(row.querySelector('img')).toBeNull();
  });

  it('draws a picture as one', () => {
    const row = shown('image');
    expect(row.querySelector('img')).toHaveAttribute(
      'src',
      '/uploads/river.image',
    );
    expect(row.querySelector('video')).toBeNull();
  });
});
