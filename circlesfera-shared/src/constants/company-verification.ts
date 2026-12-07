/**
 * Company verification of a Business Profile, in every country where the
 * Business plan can be paid (owner decision, 5 December 2026):
 *
 * - In a member state of the European Union, the VAT number, which VIES is
 *   asked about, and a company registry document.
 * - Elsewhere, a registry document issued in the last 12 months and a tax or
 *   registration number.
 * - A sole trader outside Spain may leave the number out, and never gives a
 *   personal identity number.
 */

/** The member states of the European Union, as ISO 3166-1 alpha-2 codes. */
export const EU_COUNTRY_CODES = [
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
] as const;

export type EuCountryCode = (typeof EU_COUNTRY_CODES)[number];

const EU = new Set<string>(EU_COUNTRY_CODES);

export function isEuCountry(country: string): country is EuCountryCode {
  return EU.has(country);
}

/**
 * The prefix of a member state's VAT numbers in VIES: its ISO code, except
 * Greece, which is EL.
 */
export function viesPrefix(country: EuCountryCode): string {
  return country === 'GR' ? 'EL' : country;
}

/**
 * The member states where the VAT number of a sole trader is, or contains,
 * the person's identity number: Bulgaria (EGN), Czechia (rodné číslo),
 * Croatia (OIB), Latvia (personas kods) and Sweden (personnummer followed by
 * 01). It is still their legal tax number, so it is accepted and asked of
 * VIES as in any member state, not refused (owner decision, 8 December
 * 2026); it is protected instead: stored encrypted like every company
 * number, shown to staff with only its last 4 characters until one of them
 * asks to see it (the reading is recorded), and never shown publicly.
 */
export const EU_SOLE_TRADER_VAT_HOLDS_PERSONAL_ID: readonly EuCountryCode[] = [
  'BG',
  'CZ',
  'HR',
  'LV',
  'SE',
];

/**
 * The shape of the VAT number of each member state, without its prefix, upper
 * case and without spaces, dots or dashes. Only the shape: VIES says whether
 * it is registered. Spain is checked with its control character instead (a
 * CIF, or the NIF or NIE of a sole trader).
 */
export const EU_VAT_NUMBER_PATTERNS: Record<
  Exclude<EuCountryCode, 'ES'>,
  RegExp
> = {
  AT: /^U\d{8}$/,
  BE: /^[01]\d{9}$/,
  BG: /^\d{9,10}$/,
  CY: /^\d{8}[A-Z]$/,
  CZ: /^\d{8,10}$/,
  DE: /^\d{9}$/,
  DK: /^\d{8}$/,
  EE: /^\d{9}$/,
  FI: /^\d{8}$/,
  FR: /^[0-9A-HJ-NP-Z]{2}\d{9}$/,
  GR: /^\d{9}$/,
  HR: /^\d{11}$/,
  HU: /^\d{8}$/,
  IE: /^(\d{7}[A-W][A-IW]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^\d{11}$/,
  LT: /^(\d{9}|\d{12})$/,
  LU: /^\d{8}$/,
  LV: /^\d{11}$/,
  MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/,
  PL: /^\d{10}$/,
  PT: /^\d{9}$/,
  RO: /^[1-9]\d{1,9}$/,
  SE: /^\d{10}01$/,
  SI: /^\d{8}$/,
  SK: /^\d{10}$/,
};

/**
 * A tax or registration number outside the European Union, once written in
 * capitals without spaces, dots or dashes: letters, digits and slashes, with
 * at least one digit.
 */
export const COMPANY_REGISTRATION_NUMBER_PATTERN = /^(?=.*\d)[A-Z0-9/]{3,40}$/;
export const COMPANY_REGISTRATION_NUMBER_MAX = 40;

/**
 * Outside the European Union, the registry document is at most this many
 * months old, counted from the day it was issued.
 */
export const COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS = 12;
