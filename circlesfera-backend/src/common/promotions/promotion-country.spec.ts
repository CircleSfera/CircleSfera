import { describe, expect, it } from 'vitest';
import {
  adCountryOf,
  promotionReaches,
  viewerCountryOf,
} from './promotion-country.js';

// One for every language, of somebody in a country.
const reaches = (countries: string | null, country: string | null) =>
  promotionReaches({ countries, languages: [] }, { country, language: 'es' });

describe('promotion country', () => {
  it('takes the country chosen in settings before the one of the network', () => {
    expect(
      viewerCountryOf({ signupCountry: 'FR', settings: { country: 'ES' } }),
    ).toBe('ES');
    expect(
      viewerCountryOf({ signupCountry: 'FR', settings: { country: null } }),
    ).toBe('FR');
    expect(viewerCountryOf({ signupCountry: null, settings: null })).toBeNull();
    expect(viewerCountryOf(undefined)).toBeNull();
  });

  it('takes no country of whoever objects to ads chosen by context', () => {
    const person = { signupCountry: 'FR', settings: { country: 'ES' } };
    expect(adCountryOf(person)).toBe('ES');
    expect(adCountryOf({ ...person, adContextObjection: null })).toBe('ES');
    expect(
      adCountryOf({ ...person, adContextObjection: { userId: 'u1' } }),
    ).toBeNull();
    expect(adCountryOf(null)).toBeNull();
  });

  it('reaches everywhere when no country is named', () => {
    expect(reaches(null, null)).toBe(true);
    expect(reaches('', 'ES')).toBe(true);
  });

  it('reaches only viewers in one of the countries named', () => {
    expect(reaches('ES,FR', 'FR')).toBe(true);
    expect(reaches('ES,FR', 'DE')).toBe(false);
  });

  it('does not reach a viewer whose country is not known', () => {
    expect(reaches('ES', null)).toBe(false);
  });

  it('reaches only who uses the app in one of its languages, wherever they are', () => {
    const spanish = { countries: null, languages: ['es'] };
    expect(promotionReaches(spanish, { country: null, language: 'es' })).toBe(
      true,
    );
    expect(promotionReaches(spanish, { country: 'ES', language: 'en' })).toBe(
      false,
    );
    const inSpain = { countries: 'ES', languages: ['es', 'en'] };
    expect(promotionReaches(inSpain, { country: 'ES', language: 'en' })).toBe(
      true,
    );
    expect(promotionReaches(inSpain, { country: 'FR', language: 'en' })).toBe(
      false,
    );
  });
});
