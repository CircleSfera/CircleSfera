import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OgImageCache } from './og-image-cache.js';

// The card images kept in the server's own memory: never more than its
// bytes and its count, the least recently used first to go, each for a
// while only.
describe('OgImageCache', () => {
  const bytes = (n: number) => Buffer.alloc(n);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives back what it keeps, and a picture that could not be drawn as null', () => {
    const cache = new OgImageCache(1000, 10, 60_000);
    const image = bytes(10);
    cache.set('a', image);
    cache.set('b', null);

    expect(cache.get('a')).toBe(image);
    expect(cache.get('b')).toBeNull();
    expect(cache.get('c')).toBeUndefined();
  });

  it('never holds more bytes than its bound, letting the least recently used go first', () => {
    // Each entry: a one-letter key and 300 bytes.
    const cache = new OgImageCache(1000, 10, 60_000);
    cache.set('a', bytes(300));
    cache.set('b', bytes(300));
    cache.set('c', bytes(300));
    cache.get('a');
    cache.set('d', bytes(300));

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.get('d')).toBeDefined();
    expect(cache.usage).toEqual({ entries: 3, bytes: 903 });
  });

  it('never holds more entries than its bound', () => {
    const cache = new OgImageCache(1_000_000, 2, 60_000);
    cache.set('a', null);
    cache.set('b', null);
    cache.set('c', null);

    expect(cache.get('a')).toBeUndefined();
    expect(cache.usage.entries).toBe(2);
  });

  it('does not keep an image larger than the whole cache', () => {
    const cache = new OgImageCache(100, 10, 60_000);
    cache.set('a', bytes(50));
    cache.set('big', bytes(200));

    expect(cache.get('big')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.usage).toEqual({ entries: 1, bytes: 51 });
  });

  it('counts an image kept again under the same key once', () => {
    const cache = new OgImageCache(1000, 10, 60_000);
    cache.set('a', bytes(100));
    cache.set('a', bytes(200));

    expect(cache.usage).toEqual({ entries: 1, bytes: 201 });
  });

  it('forgets an image once it has been kept its time', () => {
    const cache = new OgImageCache(1000, 10, 60_000);
    cache.set('a', bytes(10));

    vi.advanceTimersByTime(59_999);
    expect(cache.get('a')).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.usage).toEqual({ entries: 0, bytes: 0 });
  });
});
