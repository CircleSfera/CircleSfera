import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { AccountType, Prisma } from '@prisma/client';
import type { Cache } from 'cache-manager';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  ofAgeBornBefore,
  POSTS_IN_SEARCH_ENGINES_FROM,
} from '../src/seo/search-engine-posts.js';
import { PLAIN_CARD, PLAIN_CARD_URL } from '../src/seo/seo.service.js';
import { SITEMAP_GENERATION_KEY } from '../src/seo/sitemap-cache.js';
import { UsersService } from '../src/users/users.service.js';
import { createPost, createUserWithProfile } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access */

// PD-095, against the real database: a link to a public post or Profile of
// someone 18 or older shows its card (author, the start of the caption); a private
// Profile, a minor's content, an account without a date of birth, a removed,
// hidden or mature post, a suspended Profile show the plain CircleSfera card.
// Search engines may list the public Profiles of people 18 or older (as amended, "like
// Instagram"), never another Profile; and (as amended again, as Instagram
// since 10 July 2025) the public posts of a Creator or Business Profile of
// someone 18 or older that allows it, never another post, whose pages say not to be.
describe('Link previews and search engines (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const id = uniqueSuffix();
  const userIds: string[] = [];
  const marker = (what: string) => `prv${what}${id}`;

  const author = async (
    what: string,
    user: { dateOfBirth?: Date | null; isTestAccount?: boolean } = {},
    username = `u${what}${id}`.slice(0, 30),
    accountType: AccountType = 'PERSONAL',
  ) => {
    const created = await createUserWithProfile(prisma, {
      user: { isTestAccount: user.isTestAccount ?? false },
      profile: { username, fullName: `Author ${marker(what)}`, accountType },
    });
    userIds.push(created.user.id);
    if (user.dateOfBirth !== undefined) {
      await prisma.user.update({
        where: { id: created.user.id },
        data: { dateOfBirth: user.dateOfBirth },
      });
    }
    return created.profile;
  };

  const og = (path: string) =>
    request(app.getHttpServer()).get('/api/v1/og').query({ path });
  // The card images are JPEG or PNG, read as bytes.
  const card = async (path: string) => {
    const res = await request(app.getHttpServer())
      .get(path)
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const body = res.body as Buffer;
    return {
      type: res.headers['content-type'],
      plain: body.equals(PLAIN_CARD.body),
      text: body.toString('latin1'),
      robots: res.headers['x-robots-tag'],
    };
  };

  let ofAge: { id: string; username: string };
  let ofAgePostId: string;
  // A Creator's and a Business's post search engines may list, and the
  // posts they may not, by why.
  let creator: { id: string; userId: string };
  let creatorPostId: string;
  let businessPostId: string;
  const unlisted: Record<string, string> = {};
  // Posts with a collaborator that do not keep them out.
  const listedCollab: Record<string, string> = {};
  // Posts made the day before, and on, their author's 18th birthday.
  const madeAt: Record<string, { id: string; createdAt: Date; born: Date }> =
    {};
  const plain: Record<string, string> = {};
  const plainProfiles: Record<string, string> = {};
  // A minor's private `john_<id>` beside the public `john.<id>` of someone
  // 18 or older: in a LIKE, `_` matches the dot. And the public `ann_<id>` of
  // someone 18 or older, found by
  // its own name although it has an underscore.
  const minorJohn = `john_${id}`.slice(0, 30);
  const ofAgeJohn = `john.${id}`.slice(0, 30);
  const ofAgeAnn = `ann_${id}`.slice(0, 30);

  // The site map is kept in the cache for an hour: what other specs read
  // before is forgotten, so these Profiles are read from the database.
  // Dropping the generation retires every entry (sitemap-cache.ts).
  const forgetSitemap = async () => {
    await app.get<Cache>(CACHE_MANAGER).del(SITEMAP_GENERATION_KEY);
  };

  // The first day posts may be listed, and noon of it.
  const inForceNoon = new Date(
    POSTS_IN_SEARCH_ENGINES_FROM.getTime() + 12 * 3_600_000,
  );

  beforeAll(async () => {
    // A fixed clock, still running: noon UTC of the first day posts may be
    // listed (LEGAL_TEXTS_IN_FORCE_FROM), whatever day the suite runs on.
    // Every date the fixtures take from the clock is taken from it.
    vi.useFakeTimers({
      toFake: ['Date'],
      now: inForceNoon,
      shouldAdvanceTime: true,
    });
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    ofAge = await author('ofage');
    ofAgePostId = (
      await createPost(prisma, ofAge.id, {
        caption: `Hello ${marker('caption')}`,
      })
    ).id;
    plain.removed = (
      await createPost(prisma, ofAge.id, {
        caption: marker('removed'),
        moderationStatus: 'REMOVED',
      })
    ).id;
    plain.hidden = (
      await createPost(prisma, ofAge.id, {
        caption: marker('hidden'),
        moderationStatus: 'HIDDEN',
      })
    ).id;
    plain.mature = (
      await createPost(prisma, ofAge.id, {
        caption: marker('mature'),
        contentRating: 'MATURE',
      })
    ).id;
    plain.followers = (
      await createPost(prisma, ofAge.id, {
        caption: marker('followers'),
        visibility: 'FOLLOWERS',
      })
    ).id;

    const nearlyEighteen = new Date();
    nearlyEighteen.setUTCFullYear(nearlyEighteen.getUTCFullYear() - 17);
    const minorBirth = new Date(
      Date.UTC(
        nearlyEighteen.getUTCFullYear(),
        nearlyEighteen.getUTCMonth(),
        nearlyEighteen.getUTCDate(),
      ),
    );
    const minor = await author('minor', { dateOfBirth: minorBirth });
    const noBirth = await author('nobirth', { dateOfBirth: null });
    const closed = await author('private');
    await prisma.profile.update({
      where: { id: closed.id },
      data: { privacyLevel: 'PRIVATE' },
    });
    const suspended = await author('suspended');
    await prisma.profile.update({
      where: { id: suspended.id },
      data: { suspendedUntil: new Date(Date.now() + 86_400_000) },
    });
    for (const [what, profile] of Object.entries({
      minor,
      noBirth,
      closed,
      suspended,
    })) {
      plainProfiles[what] = profile.username;
      plain[what] = (
        await createPost(prisma, profile.id, { caption: marker(what) })
      ).id;
    }

    const john = await author(
      'minorjohn',
      { dateOfBirth: minorBirth },
      minorJohn,
    );
    await prisma.profile.update({
      where: { id: john.id },
      data: { privacyLevel: 'PRIVATE' },
    });
    await author('ofagejohn', {}, ofAgeJohn);
    await author('ofageann', {}, ofAgeAnn);

    // Posts in search engines (PD-095, amended). Each post below but one
    // has passed automatic moderation, so that each is kept out (or not)
    // for its own reason only.
    const passedPost = async (
      profileId: string,
      overrides: Parameters<typeof createPost>[2] = {},
      data: Prisma.PostUpdateInput = {},
    ) => {
      const post = await createPost(prisma, profileId, overrides);
      await prisma.post.update({
        where: { id: post.id },
        data: { moderationPassedAt: new Date(), ...data },
      });
      return post.id;
    };
    creator = await author('cr', {}, undefined, 'CREATOR');
    creatorPostId = await passedPost(creator.id, {
      caption: marker('crpost'),
    });
    const business = await author('biz', {}, undefined, 'BUSINESS');
    businessPostId = await passedPost(business.id, {
      caption: marker('bizpost'),
    });
    // A Personal Profile's public post, by someone 18 or older.
    await prisma.post.update({
      where: { id: ofAgePostId },
      data: { moderationPassedAt: new Date() },
    });
    unlisted.personal = ofAgePostId;
    // Not passed by automatic moderation yet (new, or edited since).
    unlisted.notPassed = (await createPost(prisma, creator.id)).id;
    unlisted.mature = await passedPost(creator.id, {
      contentRating: 'MATURE',
    });
    unlisted.followers = await passedPost(creator.id, {
      visibility: 'FOLLOWERS',
    });
    unlisted.hidden = await passedPost(creator.id, {
      moderationStatus: 'HIDDEN',
    });
    for (const [what, data] of Object.entries({
      archived: { archivedAt: new Date() },
      deleted: { deletedAt: new Date() },
      scheduled: { scheduledStatus: 'SCHEDULED' as const },
    })) {
      unlisted[what] = await passedPost(creator.id, {}, data);
    }

    // Made before the author's 18th birthday, by someone 18 or older today: never
    // listed. Born on 29 February 2004, 18 on 1 March 2022 (2022 has no 29
    // February); and born on 15 June 2005 with a time, as dates of birth
    // written before they were kept as a day are, 18 on 15 June 2023.
    const leapBorn = await author(
      'crleap',
      { dateOfBirth: new Date('2004-02-29T00:00:00.000Z') },
      undefined,
      'CREATOR',
    );
    const timedBorn = await author(
      'crtimed',
      { dateOfBirth: new Date('2005-06-15T13:00:00.000Z') },
      undefined,
      'CREATOR',
    );
    for (const [what, profileId, createdAt] of [
      ['leapDayBefore', leapBorn.id, '2022-02-28T23:59:59.999Z'],
      ['leapBirthday', leapBorn.id, '2022-03-01T00:00:00.000Z'],
      ['timedDayBefore', timedBorn.id, '2023-06-14T23:59:59.999Z'],
      ['timedBirthday', timedBorn.id, '2023-06-15T00:00:00.000Z'],
    ] as const) {
      madeAt[what] = {
        id: await passedPost(profileId, {}, { createdAt: new Date(createdAt) }),
        createdAt: new Date(createdAt),
        born:
          profileId === leapBorn.id
            ? new Date('2004-02-29T00:00:00.000Z')
            : new Date('2005-06-15T13:00:00.000Z'),
      };
    }
    const turnedOff = await author('croff', {}, undefined, 'BUSINESS');
    await prisma.profile.update({
      where: { id: turnedOff.id },
      data: { postsInSearchEngines: false },
    });
    const creators = {
      turnedOff,
      creatorMinor: await author(
        'crminor',
        { dateOfBirth: minorBirth },
        undefined,
        'CREATOR',
      ),
      creatorNoBirth: await author(
        'crnobirth',
        { dateOfBirth: null },
        undefined,
        'CREATOR',
      ),
      creatorPrivate: await author('crpriv', {}, undefined, 'CREATOR'),
      creatorSuspended: await author('crsusp', {}, undefined, 'CREATOR'),
      creatorBanned: await author('crban', {}, undefined, 'CREATOR'),
      creatorTest: await author(
        'crtest',
        { isTestAccount: true },
        undefined,
        'CREATOR',
      ),
    };
    await prisma.profile.update({
      where: { id: creators.creatorPrivate.id },
      data: { privacyLevel: 'PRIVATE' },
    });
    await prisma.profile.update({
      where: { id: creators.creatorSuspended.id },
      data: { suspendedUntil: new Date(Date.now() + 86_400_000) },
    });
    await prisma.profile.update({
      where: { id: creators.creatorBanned.id },
      data: { isAccountBanned: true },
    });
    for (const [what, profile] of Object.entries(creators)) {
      unlisted[what] = await passedPost(profile.id);
    }

    // Collaborators: an accepted one whose own posts would not be listed
    // keeps the post out; one that would, or one still invited, does not.
    for (const [what, collaborator, status] of [
      ['collabPersonal', ofAge.id, 'ACCEPTED'],
      ['collabMinor', creators.creatorMinor.id, 'ACCEPTED'],
      ['collabNoBirth', creators.creatorNoBirth.id, 'ACCEPTED'],
      ['collabTurnedOff', turnedOff.id, 'ACCEPTED'],
      ['collabListed', business.id, 'ACCEPTED'],
      ['collabInvited', ofAge.id, 'PENDING'],
    ] as const) {
      const postId = await passedPost(creator.id);
      await prisma.postCollaborator.create({
        data: { postId, profileId: collaborator, status },
      });
      if (what === 'collabListed' || what === 'collabInvited') {
        listedCollab[what] = postId;
      } else {
        unlisted[what] = postId;
      }
    }
    // A collaborator listed today who was under 18 when the post was made
    // keeps it out, by the author's birthday arithmetic: the leap-born
    // Creator turned 18 on 1 March 2022, the one born with a time on 15
    // June 2023. The author, born in 1995, was 18 or older on every one of
    // these days.
    for (const [what, collaborator, createdAt] of [
      ['collabLeapDayBefore', leapBorn.id, '2022-02-28T23:59:59.999Z'],
      ['collabLeapBirthday', leapBorn.id, '2022-03-01T00:00:00.000Z'],
      ['collabTimedDayBefore', timedBorn.id, '2023-06-14T23:59:59.999Z'],
      ['collabTimedBirthday', timedBorn.id, '2023-06-15T00:00:00.000Z'],
    ] as const) {
      const postId = await passedPost(
        creator.id,
        {},
        { createdAt: new Date(createdAt) },
      );
      await prisma.postCollaborator.create({
        data: { postId, profileId: collaborator, status: 'ACCEPTED' },
      });
      if (what.endsWith('Birthday')) {
        listedCollab[what] = postId;
      } else {
        unlisted[what] = postId;
      }
    }
    await forgetSitemap();
  });

  afterAll(async () => {
    // The app is closed even when the fixtures cannot be deleted: the
    // failure still fails the suite, without leaving its connections open.
    try {
      if (prisma && userIds.length) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally {
      if (app) await app.close();
      vi.useRealTimers();
    }
  });

  it('shows the card of a public post of a Personal Profile of someone 18 or older, with author and caption, marked not to be listed', async () => {
    const res = await og(`/p/${ofAgePostId}`).expect(200);
    expect(res.text).toContain(marker('ofage'));
    expect(res.text).toContain(marker('caption'));
    expect(res.text).toContain(`/api/v1/og-image/post/${ofAgePostId}`);
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    expect(res.headers['x-robots-tag']).toBe('noindex');

    // The card is drawn from the post's own picture, read only from this
    // server's storage: the factory's picture is not one of its files, so
    // the plain card, which names no one.
    const image = await card(`/api/v1/og-image/post/${ofAgePostId}`);
    expect(image.type).toBe('image/png');
    expect(image.plain).toBe(true);
    expect(image.text).not.toContain(marker('ofage'));
    expect(image.robots).toBe('noindex');
  });

  // PD-095 as amended ("like Instagram"): a public Profile of someone 18 or older is
  // listed by search engines, with its name, username and bio.
  it('shows the card of a public Profile of someone 18 or older, which search engines may list', async () => {
    const res = await og(`/${ofAge.username}`).expect(200);
    expect(res.text).toContain(marker('ofage'));
    expect(res.text).toContain(`@${ofAge.username}`);
    expect(res.text).not.toContain('noindex');
    expect(res.text).not.toMatch(/Followers/);
    expect(res.headers['x-robots-tag']).toBeUndefined();
  });

  it.each([
    'removed',
    'hidden',
    'mature',
    'followers',
    'minor',
    'noBirth',
    'closed',
    'suspended',
  ])('shows the plain card for the %s post', async (what) => {
    const postId = plain[what];
    const page = await og(`/p/${postId}`).expect(200);
    const image = await card(`/api/v1/og-image/post/${postId}`);

    for (const body of [page.text, image.text]) {
      expect(body).not.toContain(marker(what));
      expect(body).not.toContain('Author prv');
    }
    expect(image.type).toBe('image/png');
    expect(image.plain).toBe(true);
    expect(page.text).toContain(`content="${PLAIN_CARD_URL}"`);
    expect(page.headers['x-robots-tag']).toBe('noindex');
  });

  it.each(['minor', 'noBirth', 'closed', 'suspended'])(
    'shows the plain card for the %s Profile',
    async (what) => {
      const username = plainProfiles[what];
      const page = await og(`/${username}`).expect(200);
      const image = await card(`/api/v1/og-image/profile/${username}`);

      for (const body of [page.text, image.text]) {
        expect(body).not.toContain('Author prv');
      }
      expect(image.type).toBe('image/png');
      expect(image.plain).toBe(true);
      expect(page.text).toContain(`content="${PLAIN_CARD_URL}"`);
      expect(page.headers['x-robots-tag']).toBe('noindex');
    },
  );

  // Every part of one kind the index lists, read together.
  const sitemapOf = async (kind: 'profiles' | 'posts') => {
    const index = await request(app.getHttpServer())
      .get('/api/v1/sitemap.xml')
      .expect(200);
    const text = String(index.text ?? index.body);
    expect(text).toContain('sitemap-pages-1.xml');
    const parts = [
      ...text.matchAll(new RegExp(`sitemap-${kind}-(\\d+)\\.xml`, 'g')),
    ].map((m) => m[1]);
    let listed = '';
    for (const part of parts) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/sitemap/${kind}/${part}`)
        .expect(200);
      listed += String(res.text ?? res.body);
    }
    return { parts, listed };
  };

  it('lists the public Profiles of people 18 or older for search engines, and no other Profile', async () => {
    const { parts, listed } = await sitemapOf('profiles');
    expect(parts.length).toBeGreaterThan(0);
    expect(listed).toContain(`https://circlesfera.com/${ofAge.username}<`);
    for (const username of [...Object.values(plainProfiles), minorJohn]) {
      expect(listed).not.toContain(`/${username}<`);
    }
    expect(listed).toContain(`https://circlesfera.com/${ofAgeJohn}<`);
    expect(listed).not.toContain('/p/');
  });

  // PD-095 as amended (as Instagram since 10 July 2025): the public posts of
  // a Creator or Business Profile of someone 18 or older that allows it, and
  // no other.
  it('lists the public posts of Creator and Business Profiles of people 18 or older that allow it, and no other post', async () => {
    const { parts, listed } = await sitemapOf('posts');
    expect(parts.length).toBeGreaterThan(0);
    expect(listed).toContain(`https://circlesfera.com/p/${creatorPostId}<`);
    expect(listed).toContain(`https://circlesfera.com/p/${businessPostId}<`);
    for (const [what, postId] of Object.entries({ ...unlisted, ...plain })) {
      expect(listed, what).not.toContain(postId);
    }
  });

  // PD-095, owner's decision of 15 December 2026: no post is listed before
  // the Privacy Policy that says so is in force (LEGAL_TEXTS_IN_FORCE_FROM,
  // a UTC day), and every listable post is from midnight UTC of it, with
  // nothing kept from before standing in the way.
  it('lists no post before the day the Privacy Policy that announces it is in force, and lists them from midnight UTC of it', async () => {
    try {
      await forgetSitemap();
      vi.setSystemTime(
        new Date(POSTS_IN_SEARCH_ENGINES_FROM.getTime() - 60_000),
      );

      const before = await request(app.getHttpServer())
        .get('/api/v1/sitemap.xml')
        .expect(200);
      expect(String(before.text ?? before.body)).not.toContain('sitemap-posts');
      await request(app.getHttpServer())
        .get('/api/v1/sitemap/posts/1')
        .expect(404);
      const page = await og(`/p/${creatorPostId}`).expect(200);
      expect(page.headers['x-robots-tag']).toBe('noindex');
      expect(page.text).not.toContain('canonical');
      // The card still shows: it is about search engines only.
      expect(page.text).toContain(marker('crpost'));

      // Midnight UTC, the cache not dropped: the count of none kept a
      // minute ago is not read.
      vi.setSystemTime(POSTS_IN_SEARCH_ENGINES_FROM);
      const { parts, listed } = await sitemapOf('posts');
      expect(parts.length).toBeGreaterThan(0);
      expect(listed).toContain(`https://circlesfera.com/p/${creatorPostId}<`);
      const listedPage = await og(`/p/${creatorPostId}`).expect(200);
      expect(listedPage.headers['x-robots-tag']).toBeUndefined();
      expect(listedPage.text).toContain(
        `<link rel="canonical" href="https://circlesfera.com/p/${creatorPostId}">`,
      );
    } finally {
      vi.setSystemTime(inForceNoon);
    }
  });

  it('marks the page of such a post to be listed, at its own address, and every other post not to be', async () => {
    const listed = await og(`/p/${creatorPostId}`).expect(200);
    expect(listed.headers['x-robots-tag']).toBeUndefined();
    expect(listed.text).not.toContain('noindex');
    expect(listed.text).toContain(
      `<link rel="canonical" href="https://circlesfera.com/p/${creatorPostId}">`,
    );
    expect(listed.text).toContain(marker('crpost'));

    const other = await og(`/p/${creatorPostId}?x=1`).expect(200);
    expect(other.headers['x-robots-tag']).toBe('noindex');

    for (const [what, postId] of Object.entries(unlisted)) {
      const page = await og(`/p/${postId}`).expect(200);
      expect(page.headers['x-robots-tag'], what).toBe('noindex');
      expect(page.text, what).toContain(
        '<meta name="robots" content="noindex">',
      );
      expect(page.text, what).not.toContain('canonical');
    }
  });

  // An accepted collaborator whose own posts would not be listed (Personal,
  // a minor, no date of birth, turned off), or who was under 18 on the day
  // the post was made, keeps the post out of the site map and its page; a
  // listed one who was 18 by then, or one only invited, does not.
  it('keeps out a post with an accepted collaborator who would not be listed, and only then', async () => {
    const { listed } = await sitemapOf('posts');
    for (const [what, postId] of Object.entries(listedCollab)) {
      expect(listed, what).toContain(`https://circlesfera.com/p/${postId}<`);
      const page = await og(`/p/${postId}`).expect(200);
      expect(page.headers['x-robots-tag'], what).toBeUndefined();
    }
    for (const what of [
      'collabPersonal',
      'collabMinor',
      'collabNoBirth',
      'collabTurnedOff',
      'collabLeapDayBefore',
      'collabTimedDayBefore',
    ]) {
      expect(listed, what).not.toContain(unlisted[what]);
    }
    expect(Object.keys(listedCollab)).toEqual(
      expect.arrayContaining(['collabLeapBirthday', 'collabTimedBirthday']),
    );
  });

  // A post made while its author was under 18 is never listed, even once
  // they are 18 or older: from the 18th birthday on, as latestBirthDateOfAge
  // counts it (UTC calendar days; born on 29 February, 1 March in a year
  // without that day; a date of birth with a time counts as its day).
  it('lists a post only if it was made on or after its author’s 18th birthday', async () => {
    const { listed } = await sitemapOf('posts');
    for (const [what, post] of Object.entries(madeAt)) {
      // As the preview rule reads 18 or older on a day (ofAgeBornBefore, built
      // on latestBirthDateOfAge: a date of birth with a time counts as its
      // day), here on the day the post was made.
      const ofAgeThen = post.born < ofAgeBornBefore(post.createdAt);
      expect(ofAgeThen, what).toBe(what.endsWith('Birthday'));
      const page = await og(`/p/${post.id}`).expect(200);
      if (ofAgeThen) {
        expect(listed, what).toContain(`https://circlesfera.com/p/${post.id}<`);
        expect(page.headers['x-robots-tag'], what).toBeUndefined();
      } else {
        expect(listed, what).not.toContain(post.id);
        expect(page.headers['x-robots-tag'], what).toBe('noindex');
      }
    }
  });

  // Editing a caption or cover sends a post back to automatic moderation
  // (PostsService.update clears moderationPassedAt): until it passes again
  // its page says noindex.
  it('marks a post noindex while automatic moderation has not passed it again', async () => {
    const postId = await (async () => {
      const post = await createPost(prisma, creator.id);
      await prisma.post.update({
        where: { id: post.id },
        data: { moderationPassedAt: new Date() },
      });
      return post.id;
    })();
    expect(
      (await og(`/p/${postId}`).expect(200)).headers['x-robots-tag'],
    ).toBeUndefined();
    await prisma.post.update({
      where: { id: postId },
      data: { moderationPassedAt: null },
    });
    expect((await og(`/p/${postId}`).expect(200)).headers['x-robots-tag']).toBe(
      'noindex',
    );
  });

  // Turned off in the settings, the Profile's posts leave the site map at
  // the next request and their pages say noindex at once; turned on again,
  // they come back.
  it('takes the posts out of search engines at once when the Profile turns it off', async () => {
    const users = app.get(UsersService);
    // The site map is read, and kept, while the post is listed.
    expect((await sitemapOf('posts')).listed).toContain(creatorPostId);

    const off = await users.updateSettings(creator.userId, creator.id, {
      postsInSearchEngines: false,
    });
    expect(off).toMatchObject({ postsInSearchEngines: false });

    expect((await sitemapOf('posts')).listed).not.toContain(creatorPostId);
    const page = await og(`/p/${creatorPostId}`).expect(200);
    expect(page.headers['x-robots-tag']).toBe('noindex');
    expect(page.text).not.toContain('canonical');
    // The card still shows: it is about search engines only.
    expect(page.text).toContain(marker('crpost'));

    await users.updateSettings(creator.userId, creator.id, {
      postsInSearchEngines: true,
    });
    expect((await sitemapOf('posts')).listed).toContain(creatorPostId);
    expect(
      (await og(`/p/${creatorPostId}`).expect(200)).headers['x-robots-tag'],
    ).toBeUndefined();
  });

  it('offers the choice to a Creator Profile of someone 18 or older only, and refuses it to a Personal one', async () => {
    const users = app.get(UsersService);
    await expect(
      users.getSettings(creator.userId, creator.id),
    ).resolves.toMatchObject({ postsInSearchEngines: true });
    const personal = await prisma.profile.findUniqueOrThrow({
      where: { id: ofAge.id },
      select: { id: true, userId: true },
    });
    const settings = await users.getSettings(personal.userId, personal.id);
    expect(settings).not.toHaveProperty('postsInSearchEngines');
    await expect(
      users.updateSettings(personal.userId, personal.id, {
        postsInSearchEngines: true,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  // The minor's private john_<id> must not show, nor be listed with, the
  // public john.<id> of someone 18 or older.
  it('never shows another Profile whose name the address only looks like', async () => {
    const res = await og(`/${minorJohn}`).expect(200);
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    expect(res.text).not.toContain(marker('ofagejohn'));
    expect(res.text).not.toContain(marker('minorjohn'));
    expect(res.text).not.toContain('canonical');
    expect(res.text).toContain(`content="${PLAIN_CARD_URL}"`);

    const image = await card(`/api/v1/og-image/profile/${minorJohn}`);
    expect(image.plain).toBe(true);
    expect(image.text).not.toContain(marker('ofagejohn'));
    expect(image.text).not.toContain('Author prv');
  });

  it('serves the plain card every other page shows, as a PNG', async () => {
    const image = await card('/api/v1/og-image/plain');
    expect(image.type).toBe('image/png');
    expect(image.plain).toBe(true);
    expect(image.robots).toBe('noindex');
  });

  it('lists a Profile only at its own address, and points the others there', async () => {
    const own = await og(`/${ofAgeJohn}`).expect(200);
    expect(own.headers['x-robots-tag']).toBeUndefined();
    expect(own.text).toContain(marker('ofagejohn'));
    expect(own.text).toContain(
      `<link rel="canonical" href="https://circlesfera.com/${ofAgeJohn}">`,
    );

    for (const path of [
      `/${ofAgeJohn.toUpperCase()}`,
      `/${ofAgeJohn}/`,
      `/${ofAgeJohn}?x=1`,
    ]) {
      const other = await og(path).expect(200);
      expect(other.headers['x-robots-tag'], path).toBe('noindex');
      expect(other.text, path).toContain(marker('ofagejohn'));
      expect(other.text, path).toContain(
        `<link rel="canonical" href="https://circlesfera.com/${ofAgeJohn}">`,
      );
    }
  });

  it('finds a Profile with an underscore in its name by that name', async () => {
    const res = await og(`/${ofAgeAnn}`).expect(200);
    expect(res.text).toContain(marker('ofageann'));
    expect(res.headers['x-robots-tag']).toBeUndefined();
  });

  it('leaves CircleSfera’s own pages listable', async () => {
    for (const path of ['/', '/pricing', '/help']) {
      const res = await og(path).expect(200);
      expect(res.headers['x-robots-tag'], path).toBeUndefined();
      expect(res.text).not.toContain('noindex');
    }
  });
});
