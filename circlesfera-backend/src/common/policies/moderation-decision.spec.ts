import { describe, expect, it, vi } from 'vitest';
import { setModerationStatus } from './moderation-decision.js';

describe('setModerationStatus', () => {
  it.each([
    ['POST', 'POST_NOT_FOUND'],
    ['STORY', 'STORY_NOT_FOUND'],
    ['COMMENT', 'COMMENT_NOT_FOUND'],
  ] as const)(
    'says that a %s erased first is not there',
    async (type, errorCode) => {
      const update = vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('no row'), { code: 'P2025' }),
        );
      const db = { post: { update }, story: { update }, comment: { update } };

      await expect(
        setModerationStatus(db as never, type, 'x-1', 'REMOVED'),
      ).rejects.toMatchObject({ errorCode, status: 404 });
    },
  );
});
