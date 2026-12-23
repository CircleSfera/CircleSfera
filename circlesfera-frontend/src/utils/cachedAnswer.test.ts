import { describe, expect, it } from 'vitest';
import { isCachedAnswer, markCached } from './cachedAnswer';

describe('an answer the service worker had kept', () => {
  it('is the same one, and says so', async () => {
    const kept = markCached(
      new Response('{"a":1}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    expect(await kept.json()).toEqual({ a: 1 });
    expect(kept.headers.get('content-type')).toBe('application/json');
    expect(
      isCachedAnswer({ headers: Object.fromEntries(kept.headers.entries()) }),
    ).toBe(true);
  });

  it('is left as it is when it cannot be copied', () => {
    const failed = Response.error();
    expect(markCached(failed)).toBe(failed);
  });

  it('is not one that comes from the server', () => {
    expect(isCachedAnswer({ headers: { date: 'now' } })).toBe(false);
    expect(isCachedAnswer({})).toBe(false);
  });
});
