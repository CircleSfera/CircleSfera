import { LEGAL_TEXTS_IN_FORCE_FROM } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import {
  inForceFrom,
  legalTextsDay,
  legalTextsInForce,
} from './legalTextsDate';

describe('inForceFrom', () => {
  it('is in force from 00:00 UTC of the given day', () => {
    expect(inForceFrom('2027-06-01', new Date('2027-05-31T23:59:59Z'))).toBe(
      false,
    );
    expect(inForceFrom('2027-06-01', new Date('2027-06-01T00:00:00Z'))).toBe(
      true,
    );
  });
});

describe('legalTextsInForce', () => {
  it('the texts of 20 January 2027 are in force from that day', () => {
    expect(LEGAL_TEXTS_IN_FORCE_FROM).toBe('2027-01-20');
  });

  it('is not in force at the last minute of the day before, in UTC', () => {
    expect(legalTextsInForce(new Date('2027-01-19T23:59:59.999Z'))).toBe(false);
    expect(legalTextsInForce(new Date('2027-01-05T10:00:00Z'))).toBe(false);
  });

  it('is in force from 00:00 UTC of the day on', () => {
    expect(legalTextsInForce(new Date('2027-01-20T00:00:00Z'))).toBe(true);
    expect(legalTextsInForce(new Date('2027-03-01T12:00:00Z'))).toBe(true);
  });

  // 19 January 23:30 in UTC-5 is already 20 January 04:30 in UTC.
  it('goes by UTC, not by the local time of the person', () => {
    expect(legalTextsInForce(new Date('2027-01-19T23:30:00-05:00'))).toBe(true);
    expect(legalTextsInForce(new Date('2027-01-20T00:30:00+01:00'))).toBe(
      false,
    );
  });
});

describe('legalTextsDay', () => {
  it('writes the day in the app language, the same day everywhere', () => {
    expect(legalTextsDay('2026-12-27', 'es')).toBe('27 de diciembre de 2026');
    expect(legalTextsDay('2026-12-27', 'en')).toBe('December 27, 2026');
  });
});
