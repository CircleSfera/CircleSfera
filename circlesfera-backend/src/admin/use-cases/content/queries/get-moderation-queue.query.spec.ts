import { describe, expect, it, vi } from 'vitest';
import { GetModerationQueueQuery } from './get-moderation-queue.query.js';

describe('GetModerationQueueQuery', () => {
  const profile = { username: 'ana', avatar: null };
  const row = (id: string, day: number, over = {}) => ({
    id,
    createdAt: new Date(Date.UTC(2026, 0, day)),
    updatedAt: new Date(Date.UTC(2026, 0, day)),
    moderationStatus: 'FLAGGED',
    moderationNote: `why ${id}`,
    profile,
    ...over,
  });
  // As the client does, the note is given only to a read that asks for it.
  const table = (rows: ReturnType<typeof row>[]) => ({
    findMany: vi.fn(async ({ omit }: { omit?: { moderationNote?: boolean } }) =>
      rows.map(({ moderationNote, ...rest }) =>
        omit?.moderationNote === false ? { ...rest, moderationNote } : rest,
      ),
    ),
  });
  const setup = () => {
    const prisma = {
      post: table([row('post', 1, { caption: 'hi', type: 'POST', media: [] })]),
      story: table([row('story', 3, { url: '/s.jpg', mediaType: 'image' })]),
      comment: table([row('comment', 2, { content: 'hey' })]),
    };
    return { prisma, query: new GetModerationQueueQuery(prisma as never) };
  };

  it('gives staff why each post, story and comment is held, newest first', async () => {
    const { prisma, query } = setup();

    const { data, meta } = await query.execute();

    expect(data.map((item) => [item.entityType, item.moderationNote])).toEqual([
      ['STORY', 'why story'],
      ['COMMENT', 'why comment'],
      ['POST', 'why post'],
    ]);
    expect(meta).toEqual({ total: 3, page: 1, limit: 10, totalPages: 1 });
    for (const { findMany } of Object.values(prisma)) {
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { moderationStatus: { in: ['FLAGGED', 'HIDDEN'] } },
        }),
      );
    }
  });

  it('reads only the kind asked for, a Frame being a post', async () => {
    const { prisma, query } = setup();

    const { data } = await query.execute(1, 10, 'frame');

    expect(data.map((item) => item.id)).toEqual(['post']);
    expect(prisma.story.findMany).not.toHaveBeenCalled();
    expect(prisma.comment.findMany).not.toHaveBeenCalled();
  });
});
