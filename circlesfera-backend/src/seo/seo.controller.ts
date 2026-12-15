import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  ParseIntPipe,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  type OgImage,
  SeoService,
  SITEMAP_KINDS,
  type SitemapKind,
} from './seo.service.js';

// How often one address may ask for the card image of a post or a Profile:
// each asks the database, and may draw a picture. Link previews ask once per
// link shared; more than this from one address is not a preview.
export const OG_IMAGE_THROTTLE = { short: { limit: 60, ttl: 60_000 } };
export const OG_IMAGE_CACHE_CONTROL = 'public, max-age=300';

// The image with its own type: a JPEG, or the plain card's PNG.
const asFile = (image: OgImage) =>
  new StreamableFile(image.body, {
    type: image.contentType,
    length: image.body.length,
  });

@Controller()
export class SeoController {
  constructor(@Inject(SeoService) private readonly seoService: SeoService) {}

  // The site map index, served at /sitemap.xml by the proxy.
  @Get('sitemap.xml')
  @Header('Content-Type', 'application/xml')
  @Header('Cache-Control', 'public, max-age=3600')
  @ApiResponse({ status: 200, type: String })
  async getSitemap() {
    return this.seoService.generateSitemapIndex();
  }

  // One part of the site map, served at /sitemap-<kind>-<page>.xml.
  @Get('sitemap/:kind/:page')
  @Header('Content-Type', 'application/xml')
  @Header('Cache-Control', 'public, max-age=3600')
  @ApiResponse({ status: 200, type: String })
  async getSitemapPart(
    @Param('kind') kind: string,
    @Param('page', ParseIntPipe) page: number,
  ) {
    const part = (SITEMAP_KINDS as readonly string[]).includes(kind)
      ? await this.seoService.generateSitemapPart(kind as SitemapKind, page)
      : null;
    if (!part) throw new NotFoundException();
    return part;
  }

  @Get('robots.txt')
  @Header('Content-Type', 'text/plain')
  @ApiResponse({ status: 200, type: String })
  getRobotsTxt() {
    return this.seoService.generateRobotsTxt();
  }

  // The page crawlers and link previews read for an address of the site
  // (the web server sends them here). Search engines may list CircleSfera's
  // own pages, the Profiles the preview rule allows and the posts it allows
  // (indexablePostsSql in seo.service.ts, the rule the site map uses); any
  // other post or address says not to be.
  @Get('og')
  @Header('Content-Type', 'text/html')
  @ApiResponse({ status: 200, type: String })
  async getOpenGraphHtml(
    @Query('path') path: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!path) {
      path = '/';
    }
    const page = await this.seoService.generateOpenGraphPage(path);
    if (!page.indexable) res.setHeader('X-Robots-Tag', 'noindex');
    return page.html;
  }

  // The images of the preview cards are for the card, not for search: a
  // JPEG of the post's or the Profile's picture, or the plain card (PNG).
  // Public and drawn on the server: each address asks at most
  // OG_IMAGE_THROTTLE of it, and a drawn card is kept (SeoService).
  @Get('og-image/post/:id')
  @Throttle(OG_IMAGE_THROTTLE)
  @Header('Cache-Control', OG_IMAGE_CACHE_CONTROL)
  @Header('X-Robots-Tag', 'noindex')
  @ApiResponse({ status: 200, description: 'image/jpeg or image/png' })
  async getPostOgImage(@Param('id') id: string) {
    return asFile(await this.seoService.generatePostOgImage(id));
  }

  @Get('og-image/profile/:username')
  @Throttle(OG_IMAGE_THROTTLE)
  @Header('Cache-Control', OG_IMAGE_CACHE_CONTROL)
  @Header('X-Robots-Tag', 'noindex')
  @ApiResponse({ status: 200, description: 'image/jpeg or image/png' })
  async getProfileOgImage(@Param('username') username: string) {
    return asFile(await this.seoService.generateProfileOgImage(username));
  }

  // The plain CircleSfera card, the image of every other page.
  @Get('og-image/plain')
  @Header('Cache-Control', OG_IMAGE_CACHE_CONTROL)
  @Header('X-Robots-Tag', 'noindex')
  @ApiResponse({ status: 200, description: 'image/png' })
  getPlainOgImage() {
    return asFile(this.seoService.plainCardImage());
  }
}
