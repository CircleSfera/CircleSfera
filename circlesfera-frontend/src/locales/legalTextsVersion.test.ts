import { AD_TERMS_VERSION, LEGAL_TEXTS_VERSION } from '@circlesfera/shared';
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
  // left on the Waitlist, by people who have no account yet. Sections 2 and
  // 3 say that lives are recorded: everyone is told again, as a revision of
  // the notice.
  '2026-12-27': '72b38e1a',
  // Ads: what is kept to choose them and how to object, and who may buy them.
  // Its fingerprint takes in the Community Guidelines, the words announced and
  // those that replace them on the day. The Terms also name the plans on sale
  // (sections 6 and 8): who holds an earlier one keeps it as it was, so it
  // changes nothing for account holders and joins this version. Section 6 also
  // says how a plan is changed for another one. Privacy section 6 says that a
  // story may last longer when a plan allows it and its author chooses it:
  // nothing changes for a story shared as until then, so it joins it too.
  '2027-01-20': '27406925',
};

// Each payment of an ad campaign records the version of the advertising
// terms accepted with it (AD_TERMS_VERSION). A version names one text for
// good: when the text changes, the version does too, and its fingerprint is
// added here.
const AD_TERMS_OF_VERSION: Record<string, string> = {
  '2026-12-23': 'ae7e5950',
  // The languages an ad is aimed at are chosen too, a view is counted once per
  // person, ad and day, and the totals of a campaign are always given.
  '2026-12-24': 'd30782f6',
  // The plans whose Profiles see no ads, by their names on sale.
  '2026-12-28': '67c96ece',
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

describe('the version of the advertising terms', () => {
  it('names the text the app shows, in Spanish and English', () => {
    const shown = fingerprint(
      JSON.stringify({
        es: es.legal.ad_terms.sections,
        en: en.legal.ad_terms.sections,
      }),
    );

    expect(AD_TERMS_OF_VERSION[AD_TERMS_VERSION]).toBe(shown);
  });
});

describe('the version of the legal texts', () => {
  it('names the texts the app shows and announces, in Spanish and English', () => {
    const texts = ({ privacy, terms, community }: typeof es.legal) =>
      [privacy, terms, community].map(({ sections, next, changes }) => ({
        sections,
        next,
        changes,
      }));
    const shown = fingerprint(
      JSON.stringify({ es: texts(es.legal), en: texts(en.legal) }),
    );

    expect(TEXTS_OF_VERSION[LEGAL_TEXTS_VERSION]).toBe(shown);
  });

  // The words that replace a list on the day were written from the list of
  // then: a line added to the list meanwhile would be lost with them.
  it.each([
    ['es', es],
    ['en', en],
  ] as const)(
    'keeps every line of the lists of today, in %s',
    (_, { legal }) => {
      const { sections, next } = legal.privacy;
      for (const list of ['s2_content', 's3_content', 's6_content'] as const) {
        expect(next[list].split('\n')).toEqual(
          expect.arrayContaining(sections[list].split('\n')),
        );
      }
    },
  );
});
