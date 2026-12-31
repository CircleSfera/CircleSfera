import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AudioService } from '../src/audio/audio.service.js';
import { BookmarksService } from '../src/bookmarks/bookmarks.service.js';
import { CollectionsService } from '../src/collections/collections.service.js';
import { FeedPreferencesService } from '../src/feed/feed-preferences.service.js';
import { PlacesService } from '../src/places/places.service.js';
import { PostCollaboratorsService } from '../src/posts/post-collaborators.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SearchService } from '../src/search/search.service.js';
import { StoryStickersService } from '../src/story-stickers/story-stickers.service.js';
import { createPost, createUserWithProfile } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Whoever prefers general content finds no post rated mature on the map, on
// the page of a place or a song, nor its hashtags. Whoever allows it finds it,
// blurred if they chose so. What reaches a person directly (a post they saved,
// one shared to a story) shows blurred to both.
describe('Posts rated mature (e2e)', () => {
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const places = new PlacesService(prisma);
  const audio = new AudioService(prisma);
  const bookmarks = new BookmarksService(prisma);
  const collections = new CollectionsService(prisma);
  const stickers = new StoryStickersService(prisma, {} as never);
  const search = Object.assign(Object.create(SearchService.prototype), {
    prisma,
  }) as SearchService;

  const id = uniqueSuffix()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const tag = `mature${id}`;
  const people = { author: '', general: '', blurs: '', sees: '' };
  const userIds: string[] = [];
  const posts = { mature: '', general: '' };
  let placeId = '';
  let audioId = '';

  beforeAll(async () => {
    const settings = {
      author: { contentPreference: 'GENERAL', blurSensitiveContent: true },
      general: { contentPreference: 'GENERAL', blurSensitiveContent: false },
      blurs: { contentPreference: 'MATURE', blurSensitiveContent: true },
      sees: { contentPreference: 'MATURE', blurSensitiveContent: false },
    } as const;
    for (const who of Object.keys(people) as Array<keyof typeof people>) {
      const { user, profile } = await createUserWithProfile(prisma);
      userIds.push(user.id);
      people[who] = profile.id;
      await prisma.userSettings.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...settings[who] },
        update: settings[who],
      });
    }
    const place = await prisma.place.create({
      data: {
        mapboxId: `mb-${id}`,
        name: 'Plaza',
        latitude: 40.123,
        longitude: -3.123,
      },
    });
    placeId = place.id;
    const track = await prisma.audio.create({
      data: {
        title: 'Song',
        artist: 'Artist',
        url: `/uploads/${id}.mp3`,
        duration: 30,
      },
    });
    audioId = track.id;
    for (const [name, at] of [
      ['general', '2026-10-01T10:00:00.000Z'],
      ['mature', '2026-10-02T10:00:00.000Z'],
    ] as const) {
      const post = await createPost(prisma, people.author, {
        caption: name,
        ...(name === 'mature' ? { hashtags: [tag] } : {}),
      });
      posts[name] = post.id;
      await prisma.postMedia.deleteMany({ where: { postId: post.id } });
      await prisma.post.update({
        where: { id: post.id },
        data: {
          createdAt: new Date(at),
          contentRating: name === 'mature' ? 'MATURE' : 'GENERAL',
          placeId,
          audioId,
          media: { create: { url: `/uploads/${name}${id}.jpg` } },
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    if (placeId) await prisma.place.delete({ where: { id: placeId } });
    if (audioId) await prisma.audio.delete({ where: { id: audioId } });
    await prisma.hashtag.deleteMany({ where: { tag } });
    await prisma.$disconnect();
  });

  const seen = (list: { data: unknown[] }) =>
    Object.fromEntries(
      (
        list.data as Array<{ caption: string; shouldBlurSensitive: boolean }>
      ).map((post) => [post.caption, post.shouldBlurSensitive]),
    );
  const page = { page: 1, limit: 20 };

  it('are on the page of a place and of a song only for who allows them, or made them', async () => {
    for (const list of [
      (who?: string) => places.getPlacePosts(placeId, page, who),
      (who?: string) => audio.getAudioPosts(audioId, page, who),
    ]) {
      expect(seen(await list())).toEqual({ general: false });
      expect(seen(await list(people.general))).toEqual({ general: false });
      expect(seen(await list(people.blurs))).toEqual({
        general: false,
        mature: true,
      });
      expect(seen(await list(people.sees))).toEqual({
        general: false,
        mature: false,
      });
      expect(seen(await list(people.author))).toEqual({
        general: false,
        mature: false,
      });
    }
    expect((await places.findOne(placeId, people.general)).postCount).toBe(1);
    expect((await places.findOne(placeId, people.blurs)).postCount).toBe(2);
  });

  it('are counted on the map, and pictured only to who sees them unblurred', async () => {
    const pin = async (who: string) => {
      const { data } = await places.getMapPins(
        { minLat: 40.12, maxLat: 40.13, minLng: -3.13, maxLng: -3.12 },
        who,
      );
      return data.find((one) => one.id === placeId);
    };
    const picture = (name: string) => `/uploads/${name}${id}.jpg`;

    expect(await pin(people.general)).toMatchObject({
      postCount: 1,
      previewMedia: [picture('general')],
      markerImageUrl: picture('general'),
    });
    expect(await pin(people.blurs)).toMatchObject({
      postCount: 2,
      previewMedia: [picture('general')],
      markerImageUrl: picture('general'),
    });
    expect(await pin(people.sees)).toMatchObject({
      postCount: 2,
      previewMedia: [picture('mature'), picture('general')],
      markerImageUrl: picture('mature'),
    });
  });

  it('give no hashtag to who prefers general content', async () => {
    expect(await search.searchHashtags(tag, people.general)).toEqual([]);
    expect(await search.searchHashtags(tag, people.blurs)).toHaveLength(1);
  });

  it('show blurred in a story that shares them, but to who sees them unblurred', async () => {
    const blurred = async (who: string) =>
      (
        await stickers.sharedPostCards(
          [{ kind: 'POST', settings: { postId: posts.mature } }],
          who,
        )
      ).get(posts.mature)?.blurred;

    expect(await blurred(people.general)).toBe(true);
    expect(await blurred(people.blurs)).toBe(true);
    expect(await blurred(people.sees)).toBe(false);
    expect(await blurred(people.author)).toBe(false);
  });

  it('come without their picture in an invitation and among the hidden, for who sees them blurred', async () => {
    const collaborators = Object.assign(
      Object.create(PostCollaboratorsService.prototype),
      { prisma },
    ) as PostCollaboratorsService;
    const preferences = new FeedPreferencesService(prisma);
    const picture = `/uploads/mature${id}.jpg`;
    const pictures = async (who: string) => {
      await prisma.feedHiddenPost.create({
        data: { profileId: who, postId: posts.mature },
      });
      await prisma.postCollaborator.deleteMany({
        where: { postId: posts.mature },
      });
      await prisma.postCollaborator.create({
        data: { profileId: who, postId: posts.mature },
      });
      const [{ post }] = await collaborators.invitations(who);
      const page = await preferences.listPage(who, 'hidden-posts');
      const all = await preferences.listPreferences(who);
      return [
        post.media[0]?.url ?? null,
        (page.items[0] as { thumbnailUrl: string | null }).thumbnailUrl,
        all.hiddenPosts[0].thumbnailUrl,
      ];
    };

    expect(await pictures(people.general)).toEqual([null, null, null]);
    expect(await pictures(people.blurs)).toEqual([null, null, null]);
    expect(await pictures(people.sees)).toEqual([picture, picture, picture]);
  });

  it('show blurred among the saved, and are no cover of a collection', async () => {
    const saved = async (who: string) => {
      const collection = await collections.create(who, { name: 'Trips' });
      await prisma.bookmark.create({
        data: {
          profileId: who,
          postId: posts.mature,
          collectionId: collection.id,
        },
      });
      const { data } = await bookmarks.getBookmarks(who);
      const [{ coverUrl }] = await collections.findAll(who);
      return { data, coverUrl };
    };
    const picture = `/uploads/mature${id}.jpg`;

    const general = await saved(people.general);
    expect(seen(general)).toEqual({ mature: true });
    expect(general.coverUrl).toBeNull();
    const sees = await saved(people.sees);
    expect(seen(sees)).toEqual({ mature: false });
    expect(sees.coverUrl).toBe(picture);
    // A saved post comes with its picture, as in any other list.
    expect(sees.data[0].media).toMatchObject([{ url: picture }]);
  });
});
