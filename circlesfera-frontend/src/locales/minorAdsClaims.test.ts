import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

// PD-094: no ad of any kind, contextual included, is shown to anyone under 18
// or to an account without a date of birth. No text may still say that they
// get general ads.
const GENERAL_ADS_FOR_MINORS =
  /(menor(es)? de 18|under 18|fecha de nacimiento|date of birth)[^.]*(anuncios generales|general ads)|(anuncios generales|general ads)[^.]*(menor(es)? de 18|under 18|fecha de nacimiento|date of birth)/i;

function claims(node: unknown, path: string[] = []): string[] {
  if (typeof node === 'string') {
    return GENERAL_ADS_FOR_MINORS.test(node) ? [path.join('.')] : [];
  }
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      claims(value, [...path, key]),
    );
  }
  return [];
}

describe('no ads for minors (PD-094)', () => {
  it('no text in Spanish or English says minors or accounts without a date of birth get general ads', () => {
    expect(claims(es)).toEqual([]);
    expect(claims(en)).toEqual([]);
  });

  it('the consent screen and Settings say that no ad is shown to them', () => {
    expect(es.adsConsent.explain.never_items.minors).toBe(
      'A los menores de 18 años, y a las cuentas sin fecha de nacimiento, no les mostramos ningún anuncio.',
    );
    expect(en.adsConsent.explain.never_items.minors).toBe(
      'We show no ads at all to anyone under 18, or to accounts without a date of birth.',
    );
    expect(es.adsConsent.settings.minor).toContain(
      'No te mostramos ningún anuncio',
    );
    expect(en.adsConsent.settings.minor).toContain('We show you no ads');
    expect(es.adsConsent.settings.no_birth_date).toContain(
      'No te mostramos ningún anuncio porque tu cuenta no tiene fecha de nacimiento',
    );
    expect(en.adsConsent.settings.no_birth_date).toContain(
      'We show you no ads because your account has no date of birth',
    );
  });
});
