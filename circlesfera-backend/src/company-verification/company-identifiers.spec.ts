import { COUNTRY_CODES, EU_COUNTRY_CODES } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import {
  companyIdentifiers,
  euVatNumber,
  isPersonalIdNumber,
  isRecentRegistryDocument,
} from './company-identifiers.js';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('the number that identifies a company in its country', () => {
  it('the member states are the 27 of the EU, each a country the app knows', () => {
    expect(EU_COUNTRY_CODES).toHaveLength(27);
    for (const country of EU_COUNTRY_CODES) {
      expect(COUNTRY_CODES).toContain(country);
    }
  });

  it.each([
    // Spain: the CIF of a company, the NIF or NIE of a sole trader, with
    // or without the ES prefix.
    ['ES', 'B12345674', 'COMPANY', 'B12345674'],
    ['ES', 'ES B-12345674', 'COMPANY', 'B12345674'],
    ['ES', '12345678Z', 'SOLE_TRADER', '12345678Z'],
    ['ES', '12345678Z', 'COMPANY', null],
    ['ES', 'B12345675', 'COMPANY', null],
    // Other member states: the shape of their VAT number.
    ['DE', 'DE 123 456 789', 'COMPANY', '123456789'],
    ['DE', '123456789', 'COMPANY', '123456789'],
    ['DE', '12345678', 'COMPANY', null],
    ['FR', 'FR40303265045', 'COMPANY', '40303265045'],
    ['AT', 'ATU12345678', 'COMPANY', 'U12345678'],
    ['NL', 'NL123456789B01', 'COMPANY', '123456789B01'],
    ['IE', 'IE1234567T', 'COMPANY', '1234567T'],
    // Greece: EL in VIES, GR as people often type it; both are taken off.
    ['GR', 'EL094259216', 'COMPANY', '094259216'],
    ['GR', 'GR094259216', 'COMPANY', '094259216'],
    ['GR', 'GR 094 259 216', 'COMPANY', '094259216'],
    ['GR', 'XX094259216', 'COMPANY', null],
    ['IT', 'IT0123456789', 'COMPANY', null],
  ] as const)('%s %s as %s is %s', (country, raw, kind, expected) => {
    expect(euVatNumber(country, raw, kind)).toBe(expected);
  });

  it.each([
    // A Spanish DNI or NIE, with its control letter, anywhere but Spain.
    ['DE', '12345678Z', true],
    ['US', '12345678-Z', true],
    ['MX', 'X1234567L', true],
    ['MX', '12345678A', false],
    // Cypriot VAT numbers have the DNI's shape: not judged by it there.
    ['CY', '12345678Z', false],
    // A UK National Insurance number, in the UK.
    ['GB', 'AB 12 34 56 C', true],
    ['DE', 'AB123456C', false],
    ['GB', 'SC123456', false],
    ['GB', 'GB123456A', false],
    // A US Social Security number written with its separators; run
    // together it cannot be told from an employer number.
    ['US', '123-45-6789', true],
    ['US', '12-3456789', false],
    ['US', '123456789', false],
  ] as const)(
    'in %s, %s is a personal identity number: %s',
    (country, raw, personal) => {
      expect(isPersonalIdNumber(country, raw)).toBe(personal);
    },
  );

  it('a registry document is at most 12 months old, and not from after today', () => {
    expect(isRecentRegistryDocument(day('2026-12-07'), NOW)).toBe(true);
    expect(isRecentRegistryDocument(day('2025-12-07'), NOW)).toBe(true);
    expect(isRecentRegistryDocument(day('2025-12-06'), NOW)).toBe(false);
    // A day of margin for time zones ahead of UTC, no more.
    expect(isRecentRegistryDocument(day('2026-12-08'), NOW)).toBe(true);
    expect(isRecentRegistryDocument(day('2026-12-09'), NOW)).toBe(false);
  });
});

describe('companyIdentifiers', () => {
  const refused = (details: Parameters<typeof companyIdentifiers>[0]) => {
    try {
      companyIdentifiers(details, NOW);
    } catch (error) {
      return error as { errorCode: string; details?: unknown };
    }
    throw new Error('not refused');
  };

  it('an application that names no country is Spanish, as before', () => {
    expect(
      companyIdentifiers({ kind: 'COMPANY', taxId: 'b-12345674' }, NOW),
    ).toEqual({
      country: 'ES',
      taxId: 'B12345674',
      registrationNumber: null,
      registryDocumentIssuedOn: null,
    });
    expect(refused({ kind: 'SOLE_TRADER', taxId: '' })).toMatchObject({
      errorCode: 'COMPANY_TAX_ID_INVALID',
      details: { field: 'taxId' },
    });
  });

  it('in Spain a sole trader still gives their NIF or NIE', () => {
    expect(
      companyIdentifiers(
        { kind: 'SOLE_TRADER', country: 'ES', taxId: '12345678Z' },
        NOW,
      ).taxId,
    ).toBe('12345678Z');
  });

  it('in another member state a company gives its VAT number; the registration number is not kept', () => {
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'DE',
          taxId: 'DE123456789',
          registrationNumber: 'HRB 12345',
        },
        NOW,
      ),
    ).toEqual({
      country: 'DE',
      taxId: '123456789',
      registrationNumber: null,
      registryDocumentIssuedOn: null,
    });
    expect(refused({ kind: 'COMPANY', country: 'DE' })).toMatchObject({
      errorCode: 'COMPANY_TAX_ID_INVALID',
      details: { field: 'taxId' },
    });
    expect(
      refused({ kind: 'COMPANY', country: 'DE', taxId: 'B12345674' }),
    ).toMatchObject({ errorCode: 'COMPANY_TAX_ID_INVALID' });
  });

  it('in the EU the day of the registry document is kept when given, never after today', () => {
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'FR',
          taxId: 'FR40303265045',
          registryDocumentIssuedOn: '2020-01-15',
        },
        NOW,
      ).registryDocumentIssuedOn,
    ).toEqual(day('2020-01-15'));
    expect(
      refused({
        kind: 'COMPANY',
        country: 'FR',
        taxId: 'FR40303265045',
        registryDocumentIssuedOn: '2027-01-15',
      }),
    ).toMatchObject({ errorCode: 'COMPANY_REGISTRY_DATE_INVALID' });
  });

  it.each([
    ['a&b-010203-xy1', 'A&B010203XY1'],
    ['Ñan 010203 XY1', 'ÑAN010203XY1'],
    // The same letter typed as an N and its mark.
    ['N\u0303an010203XY1', 'ÑAN010203XY1'],
  ])('a Mexican number may take an ampersand or an Ñ: %s', (typed, kept) => {
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'MX',
          registrationNumber: typed,
          registryDocumentIssuedOn: '2026-06-01',
        },
        NOW,
      ),
    ).toMatchObject({ registrationNumber: kept });
  });

  it('outside Spain a sole trader may leave the number out, in the EU or elsewhere', () => {
    expect(
      companyIdentifiers({ kind: 'SOLE_TRADER', country: 'IT' }, NOW),
    ).toMatchObject({ country: 'IT', taxId: null, registrationNumber: null });
    expect(
      companyIdentifiers(
        {
          kind: 'SOLE_TRADER',
          country: 'MX',
          registryDocumentIssuedOn: '2026-06-01',
        },
        NOW,
      ),
    ).toMatchObject({ country: 'MX', taxId: null, registrationNumber: null });
  });

  it('outside Spain a personal identity number is refused, as VAT or registration number', () => {
    expect(
      refused({ kind: 'SOLE_TRADER', country: 'PT', taxId: '12345678Z' }),
    ).toMatchObject({
      errorCode: 'COMPANY_PERSONAL_ID_NOT_ACCEPTED',
      details: { field: 'taxId' },
    });
    expect(
      refused({
        kind: 'SOLE_TRADER',
        country: 'US',
        registrationNumber: '123-45-6789',
        registryDocumentIssuedOn: '2026-06-01',
      }),
    ).toMatchObject({
      errorCode: 'COMPANY_PERSONAL_ID_NOT_ACCEPTED',
      details: { field: 'registrationNumber' },
    });
  });

  it.each([
    // The VAT number of a sole trader there holds their EGN, rodné číslo,
    // OIB, personas kods or personnummer: still their tax number, accepted
    // (and protected where it is kept and shown, see company-numbers).
    ['BG', '7501020018', 'COMPANY', '7501020018'],
    ['BG', '7501020018', 'SOLE_TRADER', '7501020018'],
    ['CZ', 'CZ7501020018', 'SOLE_TRADER', '7501020018'],
    ['HR', 'HR12345678901', 'SOLE_TRADER', '12345678901'],
    ['LV', '12345678901', 'SOLE_TRADER', '12345678901'],
    ['SE', 'SE750102001801', 'SOLE_TRADER', '750102001801'],
    ['SE', 'SE556036079301', 'COMPANY', '556036079301'],
  ] as const)(
    'in %s the VAT number %s of a %s is kept as %s',
    (country, taxId, kind, kept) => {
      expect(companyIdentifiers({ kind, country, taxId }, NOW).taxId).toBe(
        kept,
      );
    },
  );

  it('a company number is never judged as a personal identity number', () => {
    // Shaped like a DNI with its matching letter, outside the EU.
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'MX',
          registrationNumber: '12345678Z',
          registryDocumentIssuedOn: '2026-06-01',
        },
        NOW,
      ).registrationNumber,
    ).toBe('12345678Z');
    // Shaped like a UK National Insurance number, in the UK.
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'GB',
          registrationNumber: 'AB123456C',
          registryDocumentIssuedOn: '2026-06-01',
        },
        NOW,
      ).registrationNumber,
    ).toBe('AB123456C');
    // The same number from a sole trader is refused.
    expect(
      refused({
        kind: 'SOLE_TRADER',
        country: 'MX',
        registrationNumber: '12345678Z',
        registryDocumentIssuedOn: '2026-06-01',
      }),
    ).toMatchObject({ errorCode: 'COMPANY_PERSONAL_ID_NOT_ACCEPTED' });
  });

  it('outside the EU a company gives its tax or registration number and a registry document of the last 12 months', () => {
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'US',
          taxId: 'ignored',
          registrationNumber: '12-3456789',
          registryDocumentIssuedOn: '2026-03-01',
        },
        NOW,
      ),
    ).toEqual({
      country: 'US',
      taxId: null,
      registrationNumber: '123456789',
      registryDocumentIssuedOn: day('2026-03-01'),
    });
    expect(
      refused({
        kind: 'COMPANY',
        country: 'US',
        registryDocumentIssuedOn: '2026-03-01',
      }),
    ).toMatchObject({
      errorCode: 'COMPANY_TAX_ID_INVALID',
      details: { field: 'registrationNumber' },
    });
    expect(
      refused({
        kind: 'COMPANY',
        country: 'US',
        registrationNumber: '--',
        registryDocumentIssuedOn: '2026-03-01',
      }),
    ).toMatchObject({ errorCode: 'COMPANY_TAX_ID_INVALID' });
    expect(
      refused({
        kind: 'COMPANY',
        country: 'GB',
        registrationNumber: 'SC123456',
      }),
    ).toMatchObject({
      errorCode: 'COMPANY_REGISTRY_DATE_INVALID',
      details: { maxAgeMonths: 12 },
    });
    expect(
      refused({
        kind: 'COMPANY',
        country: 'GB',
        registrationNumber: 'SC123456',
        registryDocumentIssuedOn: '2025-11-30',
      }),
    ).toMatchObject({ errorCode: 'COMPANY_REGISTRY_DATE_INVALID' });
    // Slashes stay: some registers write their numbers with them.
    expect(
      companyIdentifiers(
        {
          kind: 'COMPANY',
          country: 'ZA',
          registrationNumber: '2015/123456/07',
          registryDocumentIssuedOn: '2026-11-01',
        },
        NOW,
      ).registrationNumber,
    ).toBe('2015/123456/07');
  });
});
