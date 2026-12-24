import { LEGAL_TEXTS_VERSION } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

// Every signed-in person is told once in the app of the version of the
// Privacy Policy and the Terms in force (LEGAL_TEXTS_VERSION; Privacy section
// 9, Terms section 11). Each version names one set of texts: when a text
// changes, the version changes with it, and its fingerprint is added here, so
// nobody is left untold of a change.
const TEXTS_OF_VERSION: Record<string, string> = {
  // Retention, recipients, newsletter, identity, company verification,
  // paying and promotions.
  '2026-12-05': '93bcfa34',
  // Teams on a Business profile (Terms section 2), in force from this day
  // and announced in the app before it. Privacy section 2 also names the data
  // of a support request sent without an account: it changes nothing for
  // account holders, so it joins this version and no notice is shown again.
  // Privacy section 5 also says what search engines and shared links show of
  // a public profile and its posts. And sections 2, 3 and 6 name the emails
  // left on the Waitlist, by people who have no account yet.
  '2026-12-27': '390a2583',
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

describe('the version of the legal texts', () => {
  it('names the Privacy Policy and the Terms the app shows, in Spanish and English', () => {
    const shown = fingerprint(
      JSON.stringify({
        es: {
          privacy: es.legal.privacy.sections,
          terms: es.legal.terms.sections,
        },
        en: {
          privacy: en.legal.privacy.sections,
          terms: en.legal.terms.sections,
        },
      }),
    );

    expect(TEXTS_OF_VERSION[LEGAL_TEXTS_VERSION]).toBe(shown);
  });
});
