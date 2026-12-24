import { PEOPLE_BETWEEN_STORY_ADS } from '@circlesfera/shared';
import type { Post, Story } from '../types';
import { libraryTrackUrl } from './libraryAudio';
import { storiesOfPerson } from './storyOrder';

/**
 * Where ads go among stories that start to play at `from`: before the next
 * person, each time those of a few people have played. Never after the last.
 */
export function adPlaces(
  stories: Pick<Story, 'profileId'>[],
  from: number,
): number[] {
  const places: number[] = [];
  let people = 0;
  for (let at = from; at < stories.length; ) {
    const { end } = storiesOfPerson(stories, at);
    people += 1;
    if (people % PEOPLE_BETWEEN_STORY_ADS === 0 && end < stories.length) {
      places.push(end);
    }
    at = end;
  }
  return places;
}

/**
 * The stories with the ads in their places. Only in those still to come: what
 * already played, up to `current`, stays where it is.
 */
export function withAds(
  stories: Story[],
  from: number,
  ads: Post[],
  current: number,
): Story[] {
  const waiting = ads.flatMap(asStory);
  const places = new Set(
    adPlaces(stories, from).filter((place) => place > current),
  );
  return stories.flatMap((story, index) => {
    const ad = places.has(index) ? waiting.shift() : undefined;
    return ad ? [ad, story] : [story];
  });
}

/** An ad as one more person with one story: the first picture of its post. */
function asStory(post: Post): Story[] {
  const [first] = post.media ?? [];
  if (!post.ad || !first) return [];
  const isVideo = first.type === 'video';
  const id = `ad-${post.ad.id}`;
  const track = libraryTrackUrl(post);
  return [
    {
      id,
      profileId: id,
      profile: post.profile as Story['profile'],
      url: first.url,
      // Of a video it is its stream, once there is one.
      standardUrl:
        isVideo && !first.standardUrl?.endsWith('.m3u8')
          ? null
          : first.standardUrl,
      thumbnailUrl: first.thumbnailUrl,
      mediaType: isVideo ? 'video' : 'image',
      filter: first.filter ?? undefined,
      createdAt: post.createdAt,
      expiresAt: post.createdAt,
      audio: track ? post.audio : null,
      audioStartMs: post.audioStartMs,
      adPost: post,
    },
  ];
}
