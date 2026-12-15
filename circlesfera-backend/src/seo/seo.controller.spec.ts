import type { INestApplication } from '@nestjs/common';
import sharp from 'sharp';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { createControllerApp } from '../common/testing/http-controller.js';
import { OG_IMAGE_THROTTLE, SeoController } from './seo.controller.js';
import { PLAIN_CARD, SeoService } from './seo.service.js';

describe('SeoController', () => {
  let app: INestApplication;

  const mockService = {
    generateSitemapIndex: vi.fn(),
    generateSitemapPart: vi.fn(),
    generateRobotsTxt: vi.fn(),
    generateOpenGraphPage: vi.fn(),
    generatePostOgImage: vi.fn(),
    generateProfileOgImage: vi.fn(),
    plainCardImage: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [SeoController],
      providers: [{ provide: SeoService, useValue: mockService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('delegates sitemap and robots.txt', async () => {
    mockService.generateSitemapIndex.mockResolvedValue('<sitemapindex/>');
    mockService.generateRobotsTxt.mockReturnValue('User-agent: *');

    const sitemap = await request(app.getHttpServer())
      .get('/api/v1/sitemap.xml')
      .expect(200);
    expect(sitemap.text).toBe('<sitemapindex/>');
    expect(sitemap.headers['cache-control']).toBe('public, max-age=3600');

    const robots = await request(app.getHttpServer())
      .get('/api/v1/robots.txt')
      .expect(200);
    expect(robots.text).toBe('User-agent: *');

    expect(mockService.generateSitemapIndex).toHaveBeenCalledWith();
    expect(mockService.generateRobotsTxt).toHaveBeenCalledWith();
  });

  it('serves the parts of pages, Profiles and posts, and no other kind (PD-095)', async () => {
    mockService.generateSitemapPart.mockResolvedValueOnce('<urlset/>');
    const part = await request(app.getHttpServer())
      .get('/api/v1/sitemap/profiles/2')
      .expect(200);
    expect(part.text).toBe('<urlset/>');
    expect(part.headers['content-type']).toContain('application/xml');
    expect(mockService.generateSitemapPart).toHaveBeenCalledWith('profiles', 2);

    mockService.generateSitemapPart.mockResolvedValueOnce('<urlset>p</urlset>');
    const posts = await request(app.getHttpServer())
      .get('/api/v1/sitemap/posts/1')
      .expect(200);
    expect(posts.text).toBe('<urlset>p</urlset>');
    expect(mockService.generateSitemapPart).toHaveBeenCalledWith('posts', 1);

    mockService.generateSitemapPart.mockResolvedValueOnce(null);
    await request(app.getHttpServer())
      .get('/api/v1/sitemap/pages/2')
      .expect(404);
    for (const kind of ['comments', 'messages', 'stories']) {
      await request(app.getHttpServer())
        .get(`/api/v1/sitemap/${kind}/1`)
        .expect(404);
    }
    await request(app.getHttpServer())
      .get('/api/v1/sitemap/pages/one')
      .expect(400);
    // A kind that is not listed is not asked for.
    expect(mockService.generateSitemapPart).toHaveBeenCalledTimes(3);
  });

  it('says not to list a page the service does not list, and nothing for one it lists (PD-095)', async () => {
    mockService.generateOpenGraphPage.mockResolvedValueOnce({
      html: '<html>post</html>',
      indexable: false,
    });
    const post = await request(app.getHttpServer())
      .get('/api/v1/og')
      .query({ path: '/p/post-1' })
      .expect(200);
    expect(post.text).toBe('<html>post</html>');
    expect(post.headers['x-robots-tag']).toBe('noindex');

    mockService.generateOpenGraphPage.mockResolvedValueOnce({
      html: '<html>ana</html>',
      indexable: true,
    });
    const profile = await request(app.getHttpServer())
      .get('/api/v1/og')
      .query({ path: '/ana' })
      .expect(200);
    expect(profile.text).toBe('<html>ana</html>');
    expect(profile.headers['x-robots-tag']).toBeUndefined();
  });

  // An image route, its body read as bytes whatever its type.
  const image = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      });

  // WhatsApp, Facebook, X and LinkedIn draw no SVG: each card answers a
  // JPEG, or the plain card's PNG, with its own type, kept five minutes by
  // whoever fetches it and out of search.
  it('answers each card image with its own type, out of search', async () => {
    const jpeg = await sharp({
      create: {
        width: 1200,
        height: 630,
        channels: 3,
        background: '#ff0000',
      },
    })
      .jpeg()
      .toBuffer();
    mockService.generatePostOgImage.mockResolvedValueOnce({
      body: jpeg,
      contentType: 'image/jpeg',
    });
    mockService.generateProfileOgImage.mockResolvedValueOnce({
      body: jpeg,
      contentType: 'image/jpeg',
    });
    mockService.generatePostOgImage.mockResolvedValueOnce(PLAIN_CARD);
    mockService.generateProfileOgImage.mockResolvedValueOnce(PLAIN_CARD);
    mockService.plainCardImage.mockReturnValueOnce(PLAIN_CARD);

    for (const [route, type, body] of [
      ['og-image/post/post-1', 'image/jpeg', jpeg],
      ['og-image/profile/ana', 'image/jpeg', jpeg],
      ['og-image/post/post-2', 'image/png', PLAIN_CARD.body],
      ['og-image/profile/bob', 'image/png', PLAIN_CARD.body],
      ['og-image/plain', 'image/png', PLAIN_CARD.body],
    ] as const) {
      const res = await image(`/api/v1/${route}`).expect(200);
      expect(res.headers['content-type'], route).toBe(type);
      expect(res.headers['cache-control'], route).toBe('public, max-age=300');
      expect(res.headers['x-robots-tag'], route).toBe('noindex');
      expect((res.body as Buffer).equals(body), route).toBe(true);
    }
  });

  it('serves the plain card as a PNG of 1200×630', async () => {
    mockService.plainCardImage.mockReturnValueOnce(PLAIN_CARD);
    const res = await image('/api/v1/og-image/plain').expect(200);

    const meta = await sharp(res.body as Buffer).metadata();
    expect(meta).toMatchObject({ format: 'png', width: 1200, height: 630 });
  });

  // Public routes that ask the database and may draw a picture: one address
  // asks each at most 60 times a minute (the global guard applies, and this
  // limit over its own "short" one).
  it('limits how often one address asks for the card of a post or a Profile', () => {
    expect(OG_IMAGE_THROTTLE).toEqual({ short: { limit: 60, ttl: 60_000 } });
    for (const method of [
      SeoController.prototype.getPostOgImage,
      SeoController.prototype.getProfileOgImage,
    ]) {
      expect(Reflect.getMetadata('THROTTLER:LIMITshort', method)).toBe(60);
      expect(Reflect.getMetadata('THROTTLER:TTLshort', method)).toBe(60_000);
      expect(Reflect.getMetadata('THROTTLER:SKIPdefault', method)).toBe(
        undefined,
      );
    }
    expect(
      Reflect.getMetadata('THROTTLER:SKIPdefault', SeoController),
    ).toBeUndefined();
  });

  it('generates Open Graph HTML with a path or the root fallback', async () => {
    mockService.generateOpenGraphPage.mockResolvedValue({
      html: '<html/>',
      indexable: true,
    });

    await request(app.getHttpServer())
      .get('/api/v1/og')
      .query({ path: '/u/alice' })
      .expect(200);
    await request(app.getHttpServer()).get('/api/v1/og').expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/og')
      .query({ path: '' })
      .expect(200);

    expect(mockService.generateOpenGraphPage).toHaveBeenNthCalledWith(
      1,
      '/u/alice',
    );
    expect(mockService.generateOpenGraphPage).toHaveBeenNthCalledWith(2, '/');
    expect(mockService.generateOpenGraphPage).toHaveBeenNthCalledWith(3, '/');
  });

  it('generates OG images by post id and username', async () => {
    mockService.generatePostOgImage.mockResolvedValue(PLAIN_CARD);
    mockService.generateProfileOgImage.mockResolvedValue(PLAIN_CARD);

    await request(app.getHttpServer())
      .get('/api/v1/og-image/post/post-1')
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/og-image/profile/alice')
      .expect(200);

    expect(mockService.generatePostOgImage).toHaveBeenCalledWith('post-1');
    expect(mockService.generateProfileOgImage).toHaveBeenCalledWith('alice');
  });
});
