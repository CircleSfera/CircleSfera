import { ageOn } from '@circlesfera/shared';
import type { PrismaService } from '../../prisma/prisma.service.js';

/** Whether a person is old enough for an ads rule, by their date of birth. */
export interface AdAge {
  /** At least the minimum age by the date of birth on the account. */
  adult: boolean;
  /** The account has no date of birth: treated as under age, and said so. */
  missing: boolean;
}

/**
 * The age rule of the ads features: no ad of any kind, promoted posts
 * included, for anyone under ADS_MIN_AGE (PD-094); personalised ads and
 * interests never for anyone under their own minimum (PD-084). Read by the
 * date of birth on the account, as payments read it; an account without one
 * is treated as under age, and says so.
 */
export function adAgeFrom(
  dateOfBirth: Date | null | undefined,
  minAge: number,
  day: Date = new Date(),
): AdAge {
  return {
    adult: !!dateOfBirth && ageOn(dateOfBirth, day) >= minAge,
    missing: !dateOfBirth,
  };
}

/**
 * For a query that must pick the same people adAgeFrom calls adult: a person
 * is at least `minAge` on `day` exactly when their date of birth is before
 * this instant (the start of the day after the latest such date of birth).
 * Counted on UTC calendar days, as ageOn counts; someone born on 29 February
 * comes of age on 1 March of a year without one.
 */
export function adultBornBefore(minAge: number, day: Date = new Date()): Date {
  const year = day.getUTCFullYear() - minAge;
  const month = day.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const date = Math.min(day.getUTCDate(), daysInMonth);
  return new Date(Date.UTC(year, month, date + 1));
}

/** adAgeFrom for the person (User) `userId`, read from the database. */
export async function adAgeOf(
  prisma: Pick<PrismaService, 'user'>,
  userId: string,
  minAge: number,
): Promise<AdAge> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { dateOfBirth: true },
  });
  return adAgeFrom(user?.dateOfBirth, minAge);
}
