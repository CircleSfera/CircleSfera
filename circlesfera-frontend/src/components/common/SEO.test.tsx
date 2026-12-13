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
  });

  it('index.html names the plain card, not a missing og-image.jpg', () => {
    expect(html).not.toContain('og-image.jpg');
    expect(html).toContain(`property="og:image" content="${PLAIN_CARD}"`);
    expect(html).toContain(`name="twitter:image" content="${PLAIN_CARD}"`);
  });
});
