import { AD_CONSENT_TEXT_VERSION } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

// Every answer to the ads consent is stored with AD_CONSENT_TEXT_VERSION as
// proof of the texts the person saw. Each version names one set of
// texts: when the texts of the screen or of Settings → Ads change, the
// version changes with them, and its fingerprint is added here.
const TEXTS_OF_VERSION: Record<string, string> = {
  // No ad at all for anyone under 18 or without a date of birth.
  '2026-11-29': '5ce8e28c',
  // Ads in the language of the person, by their country and not their city.
  '2026-12-24': '475376a2',
};

// FNV-1a, 32 bits: enough to tell one set of texts from another.
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

describe('the version of the ads consent texts', () => {
  it('names the texts the app shows, in Spanish and English', () => {
    const shown = fingerprint(
      JSON.stringify({ es: es.adsConsent, en: en.adsConsent }),
    );

    expect(TEXTS_OF_VERSION[AD_CONSENT_TEXT_VERSION]).toBe(shown);
  });
});
