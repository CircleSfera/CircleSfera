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
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { SeoService, SITEMAP_KINDS, type SitemapKind } from './seo.service.js';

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
  // own pages and the Profiles PD-095 allows; a post or any other address
  // says not to be.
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

  // The images of the preview cards are for the card, not for search.
  @Get('og-image/post/:id')
  @Header('Content-Type', 'image/svg+xml')
  @Header('X-Robots-Tag', 'noindex')
  @ApiResponse({ status: 200, type: String })
  async getPostOgImage(@Param('id') id: string) {
    return this.seoService.generatePostOgImage(id);
  }

  @Get('og-image/profile/:username')
  @Header('Content-Type', 'image/svg+xml')
  @Header('X-Robots-Tag', 'noindex')
  @ApiResponse({ status: 200, type: String })
  async getProfileOgImage(@Param('username') username: string) {
    return this.seoService.generateProfileOgImage(username);
  }
}
