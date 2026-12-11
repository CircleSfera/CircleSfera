import { describe, expect, it, vi } from 'vitest';
import { adAgeFrom, adAgeOf, adultBornBefore } from './ad-age.util.js';

const day = new Date('2026-11-25T12:00:00Z');

describe('adAgeFrom', () => {
  it('is adult from the day of the birthday, not the day before', () => {
    expect(adAgeFrom(new Date('2008-11-25T00:00:00Z'), 18, day)).toEqual({
      adult: true,
      missing: false,
    });
    expect(adAgeFrom(new Date('2008-11-26T00:00:00Z'), 18, day)).toEqual({
      adult: false,
      missing: false,
    });
  });

  it('treats an account without a date of birth as under age, and says so', () => {
    expect(adAgeFrom(null, 18, day)).toEqual({ adult: false, missing: true });
    expect(adAgeFrom(undefined, 18, day)).toEqual({
      adult: false,
      missing: true,
    });
  });
});

describe('adultBornBefore', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  it('picks exactly the people adAgeFrom calls adult, on every day of four years', () => {
    // Four years starting in a leap year: 29 February on both sides, and the
    // last day of every month.
    const start = Date.UTC(2028, 0, 1);
    for (let n = 0; n < 4 * 366; n++) {
      // Any hour of the day: only the calendar day counts.
      const day = new Date(start + n * DAY_MS + ((n * 7) % 24) * 3_600_000);
      const bound = adultBornBefore(18, day).getTime();
      // The dates of birth on each side of the bound, at midnight and later
      // that day.
      for (const offset of [-2, -1, 0, 1]) {
        const born = new Date(bound + offset * DAY_MS);
        for (const hours of [0, 13]) {
          const dateOfBirth = new Date(born.getTime() + hours * 3_600_000);
          expect(dateOfBirth.getTime() < bound).toBe(
            adAgeFrom(dateOfBirth, 18, day).adult,
          );
        }
      }
    }
  });

  it('comes of age on the birthday: born on 25 November 2008, adult on 25 November 2026', () => {
    expect(adultBornBefore(18, day)).toEqual(new Date('2008-11-26T00:00:00Z'));
  });
});

describe('adAgeOf', () => {
  it('reads only the date of birth of that person', async () => {
    const prisma = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ dateOfBirth: new Date('1990-01-15T00:00:00Z') }),
      },
    };

    await expect(adAgeOf(prisma as never, 'u1', 18)).resolves.toEqual({
      adult: true,
      missing: false,
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: { dateOfBirth: true },
    });
  });

  it('treats an account it cannot find as under age', async () => {
    const prisma = { user: { findUnique: vi.fn().mockResolvedValue(null) } };

    await expect(adAgeOf(prisma as never, 'gone', 18)).resolves.toEqual({
      adult: false,
      missing: true,
    });
  });
});
