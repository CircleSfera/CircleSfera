import { promises as dns } from 'node:dns';
import { type EuCountryCode, viesPrefix } from '@circlesfera/shared';
import { safeFetchMedia } from '../common/utils/safe-media-fetcher.js';
import {
  DOMAIN_META_NAME,
  DOMAIN_TXT_PREFIX,
  HOME_PAGE_MAX_BYTES,
  HOME_PAGE_TIMEOUT_MS,
  VIES_TIMEOUT_MS,
  VIES_URL,
} from './company-verification.constants.js';

// Whether a TXT record of the domain carries the application's code. A
// domain that cannot be resolved has none.
export async function hasDnsProof(
  domain: string,
  token: string,
  resolveTxt: (name: string) => Promise<string[][]> = dns.resolveTxt,
): Promise<boolean> {
  const records = await resolveTxt(domain).catch(() => [] as string[][]);
  return records.some(
    (chunks) => chunks.join('').trim() === `${DOMAIN_TXT_PREFIX}${token}`,
  );
}

// Whether the home page of the domain, or of www. on it, has the meta tag
// with the code in its head. Each is read over HTTPS from a public address
// only, bounded in size and time, and without following a redirect: a tag
// on another host proves nothing about this domain. A page that cannot be
// read has none.
export async function hasMetaProof(
  domain: string,
  token: string,
  fetchPage: typeof safeFetchMedia = safeFetchMedia,
): Promise<boolean> {
  for (const host of [domain, `www.${domain}`]) {
    try {
      const page = await fetchPage(`https://${host}/`, {
        requireHttps: true,
        allowedPorts: [443],
        maxBytes: HOME_PAGE_MAX_BYTES,
        timeoutMs: HOME_PAGE_TIMEOUT_MS,
        maxRedirects: 0,
        // An HTML page has no file signature to check.
        allowedMimeTypes: [],
      });
      if (headHasTag(page.buffer.toString('utf8'), token)) return true;
    } catch {
      // Not readable: the next host, or none.
    }
  }
  return false;
}

// The meta tag in the page's head, not in a comment or a script. The page
// is only read, never shown: tags inside a comment or a script are skipped
// by their position, nothing is removed from the text.
function headHasTag(html: string, token: string): boolean {
  const lower = html.toLowerCase();
  const headEnd = [lower.indexOf('</head'), lower.indexOf('<body')]
    .filter((at) => at >= 0)
    .reduce((first, at) => Math.min(first, at), lower.length);
  const skipped = skippedRanges(lower, headEnd);
  const tags = /<meta\b[^>]*>/gi;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    if (match.index >= headEnd) break;
    const at = match.index;
    if (skipped.some(([from, to]) => at >= from && at < to)) continue;
    const tag = match[0];
    const name = /\bname\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (name?.trim() === DOMAIN_META_NAME && content?.trim() === token) {
      return true;
    }
  }
  return false;
}

// Where comments and scripts start and end in the head, as positions; one
// left open runs to the end of the head.
function skippedRanges(lower: string, end: number): [number, number][] {
  const ranges: [number, number][] = [];
  let at = 0;
  while (at < end) {
    const comment = lower.indexOf('<!--', at);
    const script = lower.indexOf('<script', at);
    const starts = [comment, script].filter((i) => i >= 0 && i < end);
    if (starts.length === 0) break;
    const start = Math.min(...starts);
    const close =
      start === comment
        ? lower.indexOf('-->', start + 4)
        : lower.indexOf('</script', start + 7);
    const stop = close < 0 ? end : close + 1;
    ranges.push([start, stop]);
    at = stop;
  }
  return ranges;
}

export type ViesAnswer = { valid: boolean; name: string | null };

// What VIES says of the VAT number of a member state (without its prefix),
// or null when it could not be asked. VIES helps and never blocks: a null or
// a "not valid" answer only means staff check the documents without it.
// The number is sent in the body of a POST, never in the address, which
// tracing records (VIES_URL).
export async function askVies(
  country: EuCountryCode,
  taxId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ViesAnswer | null> {
  try {
    const response = await fetchImpl(VIES_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        countryCode: viesPrefix(country),
        vatNumber: taxId,
      }),
      signal: AbortSignal.timeout(VIES_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      valid?: unknown;
      name?: unknown;
      actionSucceed?: unknown;
      errorWrappers?: unknown;
    };
    // A national service that is down, or too many requests, is reported
    // with its errors: that is no answer at all.
    if (
      body.actionSucceed === false ||
      (Array.isArray(body.errorWrappers) && body.errorWrappers.length > 0)
    ) {
      return null;
    }
    if (typeof body.valid !== 'boolean') return null;
    const name =
      typeof body.name === 'string' && body.name.trim() && body.name !== '---'
        ? body.name.trim()
        : null;
    return { valid: body.valid, name };
  } catch {
    return null;
  }
}
