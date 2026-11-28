import type { INestApplication } from '@nestjs/common';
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
import { SeoController } from './seo.controller.js';
import { SeoService } from './seo.service.js';

describe('SeoController', () => {
  let app: INestApplication;

  const mockService = {
    generateSitemapIndex: vi.fn(),
    generateSitemapPart: vi.fn(),
    generateRobotsTxt: vi.fn(),
    generateOpenGraphHtml: vi.fn(),
    generatePostOgImage: vi.fn(),
    generateProfileOgImage: vi.fn(),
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
    mockService.generateSitemapIndex.mockReturnValue('<sitemapindex/>');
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

  it('serves the part of CircleSfera’s own pages, and no part of Profiles or posts (PD-095)', async () => {
    mockService.generateSitemapPart.mockReturnValueOnce('<urlset/>');
    const part = await request(app.getHttpServer())
      .get('/api/v1/sitemap/pages/1')
      .expect(200);
    expect(part.text).toBe('<urlset/>');
    expect(part.headers['content-type']).toContain('application/xml');
    expect(mockService.generateSitemapPart).toHaveBeenCalledWith('pages', 1);

    mockService.generateSitemapPart.mockReturnValueOnce(null);
    await request(app.getHttpServer())
      .get('/api/v1/sitemap/pages/2')
      .expect(404);
    for (const kind of ['profiles', 'posts', 'messages']) {
      await request(app.getHttpServer())
        .get(`/api/v1/sitemap/${kind}/1`)
        .expect(404);
    }
    await request(app.getHttpServer())
      .get('/api/v1/sitemap/pages/one')
      .expect(400);
    // A kind that is not listed is not asked for.
    expect(mockService.generateSitemapPart).toHaveBeenCalledTimes(2);
  });

  it('says not to list a Profile or post page, and leaves CircleSfera’s own pages listable (PD-095)', async () => {
    mockService.generateOpenGraphHtml.mockResolvedValue('<html/>');

    for (const path of ['/p/post-1', '/ana', '/explore/tags/sfera']) {
      const res = await request(app.getHttpServer())
        .get('/api/v1/og')
        .query({ path })
        .expect(200);
      expect(res.headers['x-robots-tag'], path).toBe('noindex');
    }
    for (const path of ['/', '/pricing', '/help/plans']) {
      const res = await request(app.getHttpServer())
        .get('/api/v1/og')
        .query({ path })
        .expect(200);
      expect(res.headers['x-robots-tag'], path).toBeUndefined();
    }
    const home = await request(app.getHttpServer()).get('/api/v1/og');
    expect(home.headers['x-robots-tag']).toBeUndefined();
  });

  it('keeps the images of the preview cards out of search', async () => {
    mockService.generatePostOgImage.mockResolvedValue('<svg/>');
    mockService.generateProfileOgImage.mockResolvedValue('<svg/>');

    for (const route of ['og-image/post/post-1', 'og-image/profile/ana']) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/${route}`)
        .expect(200);
      expect(res.headers['x-robots-tag']).toBe('noindex');
    }
  });

  it('generates Open Graph HTML with a path or the root fallback', async () => {
    mockService.generateOpenGraphHtml.mockResolvedValue('<html/>');

    await request(app.getHttpServer())
      .get('/api/v1/og')
      .query({ path: '/u/alice' })
      .expect(200);
    await request(app.getHttpServer()).get('/api/v1/og').expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/og')
      .query({ path: '' })
      .expect(200);

    expect(mockService.generateOpenGraphHtml).toHaveBeenNthCalledWith(
      1,
      '/u/alice',
    );
    expect(mockService.generateOpenGraphHtml).toHaveBeenNthCalledWith(2, '/');
    expect(mockService.generateOpenGraphHtml).toHaveBeenNthCalledWith(3, '/');
  });

  it('generates OG images by post id and username', async () => {
    mockService.generatePostOgImage.mockResolvedValue('<svg/>');
    mockService.generateProfileOgImage.mockResolvedValue('<svg/>');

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
