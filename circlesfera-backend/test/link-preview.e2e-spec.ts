import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Cache } from 'cache-manager';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PLAIN_CARD, PLAIN_CARD_URL } from '../src/seo/seo.service.js';
import { SITEMAP_GENERATION_KEY } from '../src/seo/sitemap-cache.js';
import { createPost, createUserWithProfile } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access */

// PD-095, against the real database: a link to a public post or Profile of
// an adult shows its card (author, the start of the caption); a private
// Profile, a minor's content, an account without a date of birth, a removed,
// hidden or mature post, a suspended Profile show the plain CircleSfera card.
// Search engines may list the public Profiles of adults (as amended, "like
// Instagram"), never another Profile nor a post, whose pages say not to be.
describe('Link previews and search engines (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const id = uniqueSuffix();
  const userIds: string[] = [];
  const marker = (what: string) => `prv${what}${id}`;

  const author = async (
    what: string,
    user: { dateOfBirth?: Date | null } = {},
    username = `u${what}${id}`.slice(0, 30),
  ) => {
    const created = await createUserWithProfile(prisma, {
      profile: { username, fullName: `Author ${marker(what)}` },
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

  let adult: { id: string; username: string };
  let adultPostId: string;
  const plain: Record<string, string> = {};
  const plainProfiles: Record<string, string> = {};
  // A minor's private `john_<id>` beside an adult's public `john.<id>`: in a
  // LIKE, `_` matches the dot. And an adult's public `ann_<id>`, found by
  // its own name although it has an underscore.
  const minorJohn = `john_${id}`.slice(0, 30);
  const adultJohn = `john.${id}`.slice(0, 30);
  const adultAnn = `ann_${id}`.slice(0, 30);

  // The site map is kept in the cache for an hour: what other specs read
  // before is forgotten, so these Profiles are read from the database.
  // Dropping the generation retires every entry (sitemap-cache.ts).
  const forgetSitemap = async () => {
    await app.get<Cache>(CACHE_MANAGER).del(SITEMAP_GENERATION_KEY);
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    adult = await author('adult');
    adultPostId = (
      await createPost(prisma, adult.id, {
        caption: `Hello ${marker('caption')}`,
      })
    ).id;
    plain.removed = (
      await createPost(prisma, adult.id, {
        caption: marker('removed'),
        moderationStatus: 'REMOVED',
      })
    ).id;
    plain.hidden = (
      await createPost(prisma, adult.id, {
        caption: marker('hidden'),
        moderationStatus: 'HIDDEN',
      })
    ).id;
    plain.mature = (
      await createPost(prisma, adult.id, {
        caption: marker('mature'),
        contentRating: 'MATURE',
      })
    ).id;
    plain.followers = (
      await createPost(prisma, adult.id, {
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
    await author('adultjohn', {}, adultJohn);
    await author('adultann', {}, adultAnn);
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
    }
  });

  it('shows the card of a public post of an adult, with author and caption, marked not to be listed', async () => {
    const res = await og(`/p/${adultPostId}`).expect(200);
    expect(res.text).toContain(marker('adult'));
    expect(res.text).toContain(marker('caption'));
    expect(res.text).toContain(`/api/v1/og-image/post/${adultPostId}`);
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    expect(res.headers['x-robots-tag']).toBe('noindex');

    // The card is drawn from the post's own picture, read only from this
    // server's storage: the factory's picture is not one of its files, so
    // the plain card, which names no one.
    const image = await card(`/api/v1/og-image/post/${adultPostId}`);
    expect(image.type).toBe('image/png');
    expect(image.plain).toBe(true);
    expect(image.text).not.toContain(marker('adult'));
    expect(image.robots).toBe('noindex');
  });

  // PD-095 as amended ("like Instagram"): a public Profile of an adult is
  // listed by search engines, with its name, username and bio.
  it('shows the card of a public Profile of an adult, which search engines may list', async () => {
    const res = await og(`/${adult.username}`).expect(200);
    expect(res.text).toContain(marker('adult'));
    expect(res.text).toContain(`@${adult.username}`);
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

  it('lists the public Profiles of adults for search engines, and no other Profile and no post', async () => {
    const index = await request(app.getHttpServer())
      .get('/api/v1/sitemap.xml')
      .expect(200);
    const text = String(index.text ?? index.body);
    expect(text).toContain('sitemap-pages-1.xml');
    expect(text).not.toContain('sitemap-posts');
    const parts = [...text.matchAll(/sitemap-profiles-(\d+)\.xml/g)].map(
      (m) => m[1],
    );
    expect(parts.length).toBeGreaterThan(0);

    let listed = '';
    for (const part of parts) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/sitemap/profiles/${part}`)
        .expect(200);
      listed += String(res.text ?? res.body);
    }
    expect(listed).toContain(`https://circlesfera.com/${adult.username}<`);
    for (const username of [...Object.values(plainProfiles), minorJohn]) {
      expect(listed).not.toContain(`/${username}<`);
    }
    expect(listed).toContain(`https://circlesfera.com/${adultJohn}<`);
    expect(listed).not.toContain('/p/');

    await request(app.getHttpServer())
      .get('/api/v1/sitemap/posts/1')
      .expect(404);
  });

  // The minor's private john_<id> must not show, nor be listed with, the
  // adult's public john.<id>.
  it('never shows another Profile whose name the address only looks like', async () => {
    const res = await og(`/${minorJohn}`).expect(200);
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    expect(res.text).not.toContain(marker('adultjohn'));
    expect(res.text).not.toContain(marker('minorjohn'));
    expect(res.text).not.toContain('canonical');
    expect(res.text).toContain(`content="${PLAIN_CARD_URL}"`);

    const image = await card(`/api/v1/og-image/profile/${minorJohn}`);
    expect(image.plain).toBe(true);
    expect(image.text).not.toContain(marker('adultjohn'));
    expect(image.text).not.toContain('Author prv');
  });

  it('serves the plain card every other page shows, as a PNG', async () => {
    const image = await card('/api/v1/og-image/plain');
    expect(image.type).toBe('image/png');
    expect(image.plain).toBe(true);
    expect(image.robots).toBe('noindex');
  });

  it('lists a Profile only at its own address, and points the others there', async () => {
    const own = await og(`/${adultJohn}`).expect(200);
    expect(own.headers['x-robots-tag']).toBeUndefined();
    expect(own.text).toContain(marker('adultjohn'));
    expect(own.text).toContain(
      `<link rel="canonical" href="https://circlesfera.com/${adultJohn}">`,
    );

    for (const path of [
      `/${adultJohn.toUpperCase()}`,
      `/${adultJohn}/`,
      `/${adultJohn}?x=1`,
    ]) {
      const other = await og(path).expect(200);
      expect(other.headers['x-robots-tag'], path).toBe('noindex');
      expect(other.text, path).toContain(marker('adultjohn'));
      expect(other.text, path).toContain(
        `<link rel="canonical" href="https://circlesfera.com/${adultJohn}">`,
      );
    }
  });

  it('finds a Profile with an underscore in its name by that name', async () => {
    const res = await og(`/${adultAnn}`).expect(200);
    expect(res.text).toContain(marker('adultann'));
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
