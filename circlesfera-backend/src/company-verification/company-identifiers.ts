import {
  COMPANY_REGISTRATION_NUMBER_PATTERN,
  COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS,
  ErrorCode,
  EU_VAT_NUMBER_PATTERNS,
  type EuCountryCode,
  isEuCountry,
  viesPrefix,
} from '@circlesfera/shared';
import type { CompanyKind } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { isValidTaxId, normalizeTaxId } from './spanish-tax-id.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// A UK National Insurance number: two letters (never BG, GB, KN, NK, NT, TN
// or ZZ, nor D, F, I, Q, U or V; O not second), six digits and A to D.
const UK_NATIONAL_INSURANCE =
  /^(?!BG|GB|KN|NK|NT|TN|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/;
// A US Social Security number, written as it is on the card: 3, 2 and 4
// digits apart. Run together, its 9 digits are those of an employer number
// (EIN) too, and cannot be told from one.
const US_SOCIAL_SECURITY = /^\d{3}[\s-]\d{2}[\s-]\d{4}$/;

// The VAT number of a member state, without its prefix, or null when it does
// not have the state's shape. It may be given with the prefix or without; for
// Greece with EL, its prefix in VIES, or GR, its ISO code, which people type
// too. In Spain a company gives its CIF and a sole trader their NIF or NIE,
// each checked with its control character.
export function euVatNumber(
  country: EuCountryCode,
  raw: string,
  kind: CompanyKind,
): string | null {
  const id = normalizeTaxId(raw);
  const valid = (number: string) =>
    country === 'ES'
      ? isValidTaxId(number, kind)
      : EU_VAT_NUMBER_PATTERNS[country].test(number);
  if (valid(id)) return id;
  const prefixes = new Set([viesPrefix(country), country]);
  for (const prefix of prefixes) {
    if (id.startsWith(prefix) && valid(id.slice(prefix.length))) {
      return id.slice(prefix.length);
    }
  }
  return null;
}

// A tax or registration number outside the EU, written in capitals without
// spaces, dots or dashes; null when it is not one. Only its shape is checked:
// there is no register to ask, staff match it against the documents.
export function registrationNumber(raw: string): string | null {
  const id = normalizeTaxId(raw);
  return COMPANY_REGISTRATION_NUMBER_PATTERN.test(id) ? id : null;
}

// Whether a number given outside Spain is a personal identity number, where
// its format is known: a Spanish DNI or NIE with its control letter (in every
// country but Cyprus, whose VAT numbers have the same shape), a UK National
// Insurance number, and a US Social Security number written with its
// separators. Any other country's personal numbers are not recognised here;
// staff refuse them from the documents.
export function isPersonalIdNumber(country: string, raw: string): boolean {
  const id = normalizeTaxId(raw);
  if (country !== 'CY' && isValidTaxId(id, 'SOLE_TRADER')) return true;
  if (country === 'GB' && UK_NATIONAL_INSURANCE.test(id)) return true;
  if (country === 'US' && US_SOCIAL_SECURITY.test(raw.trim())) return true;
  return false;
}

// Whether a registry document issued on `issuedOn` (a day) is at most
// COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS old on `now`, and not issued
// later than today. A day of margin after today covers time zones ahead of
// UTC.
export function isRecentRegistryDocument(issuedOn: Date, now: Date): boolean {
  const day = issuedOn.getTime();
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const earliest = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth() - COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS,
    now.getUTCDate(),
  );
  return day >= earliest && day <= today + DAY_MS;
}

export type CompanyIdentifiersInput = {
  kind: CompanyKind;
  // ISO 3166-1 alpha-2; Spain when left out.
  country?: string;
  taxId?: string | null;
  registrationNumber?: string | null;
  // YYYY-MM-DD.
  registryDocumentIssuedOn?: string | null;
};

export type CompanyIdentifiers = {
  country: string;
  taxId: string | null;
  registrationNumber: string | null;
  registryDocumentIssuedOn: Date | null;
};

// What identifies the company in its country, as the application keeps it
// (owner decision, 5 December 2026):
// - In a member state of the EU, the VAT number (in Spain the CIF, NIF or
//   NIE), which VIES is asked about. The registry document's day is kept
//   when given, never later than today.
// - Elsewhere, the tax or registration number and the day the registry
//   document was issued, at most 12 months ago.
// - A sole trader outside Spain may leave the number out, and never gives a
//   personal identity number instead of a tax number: refused where its
//   format is known (see isPersonalIdNumber). A company's number is never
//   judged as a personal one. Where a sole trader's VAT number holds their
//   identity number (as in Bulgaria, Czechia, Croatia, Latvia or Sweden) it
//   is their tax number all the same: accepted, and protected, as every
//   sole trader's is (company-numbers.ts).
// The number that does not apply to the country is not kept.
export function companyIdentifiers(
  details: CompanyIdentifiersInput,
  now: Date = new Date(),
): CompanyIdentifiers {
  const country = details.country ?? 'ES';
  const eu = isEuCountry(country);
  const field = eu ? 'taxId' : 'registrationNumber';
  const raw = (eu ? details.taxId : details.registrationNumber)?.trim() ?? '';
  const optional = details.kind === 'SOLE_TRADER' && country !== 'ES';

  if (raw && optional && isPersonalIdNumber(country, raw)) {
    throw AppException.BadRequest(
      ErrorCode.COMPANY_PERSONAL_ID_NOT_ACCEPTED,
      'A personal identity number is not accepted',
      { field },
    );
  }
  const number = !raw
    ? null
    : eu
      ? euVatNumber(country, raw, details.kind)
      : registrationNumber(raw);
  if ((raw && !number) || (!raw && !optional)) {
    throw AppException.BadRequest(
      ErrorCode.COMPANY_TAX_ID_INVALID,
      raw ? 'The number is not valid' : 'The number is missing',
      { field },
    );
  }

  const issuedOn = details.registryDocumentIssuedOn
    ? new Date(`${details.registryDocumentIssuedOn}T00:00:00.000Z`)
    : null;
  const validDay = issuedOn !== null && !Number.isNaN(issuedOn.getTime());
  const dayRefused = eu
    ? issuedOn !== null &&
      (!validDay || issuedOn.getTime() > now.getTime() + DAY_MS)
    : !validDay || !isRecentRegistryDocument(issuedOn, now);
  if (dayRefused) {
    throw AppException.BadRequest(
      ErrorCode.COMPANY_REGISTRY_DATE_INVALID,
      'The registry document is missing its day, or is too old',
      { maxAgeMonths: COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS },
    );
  }

  return {
    country,
    taxId: eu ? number : null,
    registrationNumber: eu ? null : number,
    registryDocumentIssuedOn: issuedOn,
  };
}
