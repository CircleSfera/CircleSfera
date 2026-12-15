import { describe, expect, it, vi } from 'vitest';
import {
  POSTS_IN_SEARCH_ENGINES_FROM,
  postsInSearchEnginesInForce,
} from './search-engine-posts.js';

// A later version of the legal texts, announced and not yet in force.
vi.mock('@circlesfera/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@circlesfera/shared')>()),
  LEGAL_TEXTS_VERSION: '2027-06-01',
  LEGAL_TEXTS_IN_FORCE_FROM: '2027-06-01',
}));

describe('the day posts may be listed for search engines', () => {
  it('stays the day the Privacy Policy allowed it, whatever version is announced next', () => {
    expect(POSTS_IN_SEARCH_ENGINES_FROM).toEqual(
      new Date('2026-12-27T00:00:00.000Z'),
    );
    expect(postsInSearchEnginesInForce(new Date('2027-03-01T12:00:00Z'))).toBe(
      true,
    );
    expect(
      postsInSearchEnginesInForce(new Date('2026-12-26T23:59:59.999Z')),
    ).toBe(false);
  });
});
