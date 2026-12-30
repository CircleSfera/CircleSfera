import { describe, expect, it } from 'vitest';
import { scrubSentryPayload, scrubUrl } from './sentryScrub';

describe('scrubUrl', () => {
  it('redacts the token of a password reset link', () => {
    expect(
      scrubUrl('https://circlesfera.com/reset-password?token=abc123'),
    ).toBe('https://circlesfera.com/reset-password?token=[REDACTED]');
  });

  it('redacts relative URLs and keeps harmless parameters', () => {
    expect(scrubUrl('/verify-email?token=abc&tab=posts')).toBe(
      '/verify-email?token=[REDACTED]&tab=posts',
    );
  });

  it('redacts other credential-like parameters', () => {
    expect(scrubUrl('/x?access_token=1&resetCode=2&session_id=3&q=hello')).toBe(
      '/x?access_token=[REDACTED]&resetCode=[REDACTED]&session_id=[REDACTED]&q=hello',
    );
  });

  it('redacts the address of a push subscription', () => {
    expect(
      scrubUrl('/push/unsubscribe?endpoint=https%3A%2F%2Fpush%2Fabc'),
    ).toBe('/push/unsubscribe?endpoint=[REDACTED]');
  });

  it('keeps the fragment and URLs without a query', () => {
    expect(scrubUrl('/p/1?token=a#comments')).toBe(
      '/p/1?token=[REDACTED]#comments',
    );
    expect(scrubUrl('/explore')).toBe('/explore');
  });
});

describe('scrubSentryPayload', () => {
  it('scrubs request URLs, transaction names and breadcrumb data', () => {
    const event = {
      transaction: '/reset-password?token=secret1',
      request: { url: 'https://circlesfera.com/verify-email?token=secret2' },
      breadcrumbs: [
        {
          category: 'navigation',
          data: { from: '/', to: '/reset-password?token=secret3' },
        },
      ],
      level: 'error',
    };

    const scrubbed = scrubSentryPayload(event);

    expect(JSON.stringify(scrubbed)).not.toMatch(/secret[123]/);
    expect(scrubbed.level).toBe('error');
    expect(scrubbed.breadcrumbs[0].data.from).toBe('/');
  });

  it('leaves non-string values untouched', () => {
    expect(scrubSentryPayload({ count: 3, ok: true, none: null })).toEqual({
      count: 3,
      ok: true,
      none: null,
    });
  });

  it('redacts the grant of a stored file in every place a URL travels', () => {
    const grant = 'GRANTsecret_9-x';
    const address = `https://localhost/uploads/g/${grant}/abc/master.m3u8`;
    const payloads = {
      // A streamed span: its name and its URL attributes.
      span: {
        name: `GET ${address}`,
        attributes: {
          'url.full': { type: 'string', value: address },
          'http.url': address,
        },
        data: { url: `/uploads/g/${grant}/photo.jpg` },
      },
      // A network breadcrumb.
      breadcrumb: { category: 'xhr', data: { url: address, method: 'GET' } },
      // An error event's request and context.
      event: {
        request: { url: address },
        contexts: { trace: { data: { 'http.url': address } } },
      },
      // A replay resource entry.
      replay: {
        type: 5,
        data: {
          tag: 'performanceSpan',
          payload: { op: 'resource.img', description: address, data: {} },
        },
      },
      // Percent-encoded, as in a query value.
      encoded: `/p?next=%2Fuploads%2Fg%2F${grant}%2Fphoto.jpg`,
    };

    const scrubbed = scrubSentryPayload(payloads);

    expect(JSON.stringify(scrubbed)).not.toContain(grant);
    expect(scrubbed.span.attributes['url.full'].value).toBe(
      'https://localhost/uploads/g/-/abc/master.m3u8',
    );
    expect(scrubbed.span.data.url).toBe('/uploads/g/-/photo.jpg');
    expect(scrubbed.encoded).toBe('/p?next=%2Fuploads%2Fg%2F-%2Fphoto.jpg');
  });

  it('keeps stored file addresses that carry no grant', () => {
    expect(scrubUrl('/uploads/posts/photo.jpg')).toBe(
      '/uploads/posts/photo.jpg',
    );
    expect(scrubUrl('/uploads/gallery/photo.jpg')).toBe(
      '/uploads/gallery/photo.jpg',
    );
  });

  it('redacts the token of a staff set-up link, in the query or after a #', () => {
    expect(scrubUrl('https://admin.circlesfera.com/login#enrol=abc123')).toBe(
      'https://admin.circlesfera.com/login#enrol=[REDACTED]',
    );
    expect(scrubUrl('/login?enrol=abc123')).toBe('/login?enrol=[REDACTED]');
    // A fragment that is only an anchor stays as it is.
    expect(scrubUrl('/help#privacy')).toBe('/help#privacy');
  });
});
