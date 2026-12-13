import { render, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { describe, expect, it } from 'vitest';
import html from '../../../index.html?raw';
import SEO, { DEFAULT_OG_IMAGE } from './SEO';

const PLAIN_CARD = 'https://circlesfera.com/api/v1/og-image/plain';

const metaContent = (selector: string) =>
  document.head.querySelector(selector)?.getAttribute('content');

describe('SEO preview image', () => {
  it('defaults to the plain card the server draws, a file that exists', async () => {
    expect(DEFAULT_OG_IMAGE).toBe(PLAIN_CARD);
    render(
      <HelmetProvider>
        <SEO title="Pricing" />
      </HelmetProvider>,
    );
    await waitFor(() =>
      expect(metaContent('meta[property="og:image"]')).toBe(PLAIN_CARD),
    );
    expect(metaContent('meta[name="twitter:image"]')).toBe(PLAIN_CARD);
    // Its size and type, which link previews read.
    expect(metaContent('meta[property="og:image:width"]')).toBe('1200');
    expect(metaContent('meta[property="og:image:height"]')).toBe('630');
    expect(metaContent('meta[property="og:image:type"]')).toBe('image/png');
  });

  it('keeps an image a page names', async () => {
    render(
      <HelmetProvider>
        <SEO title="Post" ogImage="https://circlesfera.com/x.jpg" />
      </HelmetProvider>,
    );
    await waitFor(() =>
      expect(metaContent('meta[property="og:image"]')).toBe(
        'https://circlesfera.com/x.jpg',
      ),
    );
    // Nothing is said of a size or type it cannot know.
    expect(document.head.querySelector('meta[property="og:image:width"]')).toBe(
      null,
    );
    expect(document.head.querySelector('meta[property="og:image:type"]')).toBe(
      null,
    );
  });

  it('index.html names the plain card, not a missing og-image.jpg', () => {
    expect(html).not.toContain('og-image.jpg');
    expect(html).toContain(`property="og:image" content="${PLAIN_CARD}"`);
    expect(html).toContain(`name="twitter:image" content="${PLAIN_CARD}"`);
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toContain('property="og:image:type" content="image/png"');
  });
});
