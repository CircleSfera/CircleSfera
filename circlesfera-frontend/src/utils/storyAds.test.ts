import { describe, expect, it } from 'vitest';
import type { Post, PromotedStory, Story } from '../types';
import { adPlaces, payerOf, withAds } from './storyAds';

// Each letter is a story of the person it names.
const stories = (people: string) =>
  [...people].map((profileId, at) => ({ id: `${at}`, profileId })) as Story[];
const ad = (id: string, over: object = {}) =>
  ({
    id: `post-${id}`,
    profileId: 'shop',
    profile: { id: 'shop', username: 'acme' },
    createdAt: '2026-05-01T09:00:00.000Z',
    media: [{ id: 'm', type: 'image', url: `https://media.test/${id}.jpg` }],
    ad: { id },
    ...over,
  }) as unknown as Post;

describe('the ads between stories', () => {
  it('go after every three people from the one opened, never after the last', () => {
    expect(adPlaces(stories('aabcdefg'), 0)).toEqual([4, 7]);
    expect(adPlaces(stories('aabcdefg'), 1)).toEqual([4, 7]);
    expect(adPlaces(stories('aabcdefg'), 2)).toEqual([5]);
    expect(adPlaces(stories('abc'), 0)).toEqual([]);
    expect(adPlaces([], 0)).toEqual([]);
  });

  it('come as one more person each, in the places still to play', () => {
    const list = stories('abcdefg');
    const people = (ads: Post[], current: number) =>
      withAds(list, 0, ads, current).map((story) => story.profileId);
    expect(people([ad('1'), ad('2')], 0)).toEqual([
      'a',
      'b',
      'c',
      'ad-1',
      'd',
      'e',
      'f',
      'ad-2',
      'g',
    ]);
    // The place that already played takes none, and moves nothing before it.
    expect(people([ad('1'), ad('2')], 3)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'ad-1',
      'g',
    ]);
    expect(people([], 0)).toEqual([...'abcdefg']);
    // One with nothing to show leaves its place to the next.
    expect(people([ad('1', { media: [] }), ad('2')], 0)).toContain('ad-2');
  });

  it('show the first picture of the post, or its video as a stream once it has one', () => {
    const shown = (media: object, over: object = {}) =>
      withAds(stories('abcd'), 0, [ad('1', { media: [media], ...over })], 0)[3];
    expect(
      shown({ type: 'image', url: 'a.jpg', standardUrl: 'b.webp' }),
    ).toMatchObject({
      mediaType: 'image',
      url: 'a.jpg',
      standardUrl: 'b.webp',
    });
    const video = { type: 'video', url: 'a.mp4' };
    expect(shown({ ...video, standardUrl: 'a.mp4' }).standardUrl).toBeNull();
    expect(shown({ ...video, standardUrl: 'a.m3u8' }).standardUrl).toBe(
      'a.m3u8',
    );
    // A track plays over it, unless it is already in its video.
    const audio = { id: 't', url: 'song.mp3' };
    expect(shown(video, { audio }).audio).toBe(audio);
    expect(shown(video, { audio, audioInVideo: true }).audio).toBeNull();
  });
});

describe('the promoted stories among them', () => {
  const promoted = (id: string, profileId = 'shop') =>
    ({
      id,
      profileId,
      isStory: true,
      isPromoted: true,
      promotionId: `promo-${id}`,
    }) as PromotedStory;

  it('take a place as an ad does, as the story they are', () => {
    const one = promoted('s9');
    const all = withAds(stories('abcdefg'), 0, [one, ad('1')], 0);
    expect(all.map(({ profileId }) => profileId)).toEqual([
      'a',
      'b',
      'c',
      'shop',
      'd',
      'e',
      'f',
      'ad-1',
      'g',
    ]);
    expect(all[3]).toBe(one);
    expect(all[3].adPost).toBeUndefined();
  });

  it('leave their place to the next when their author has stories there already', () => {
    const all = withAds(
      stories('abcd'),
      0,
      [promoted('s8', 'd'), promoted('s9')],
      0,
    );
    expect(all.map(({ profileId }) => profileId).join()).toBe('a,b,c,shop,d');
  });

  it('are paid for by their author, as an ad is by the one of its post', () => {
    expect(payerOf(promoted('s9'))).toBe('shop');
    expect(payerOf(withAds(stories('abcd'), 0, [ad('1')], 0)[3])).toBe('shop');
    expect(payerOf(stories('a')[0])).toBeUndefined();
  });
});
