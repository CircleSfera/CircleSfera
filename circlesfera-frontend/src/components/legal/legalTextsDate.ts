import { LEGAL_TEXTS_IN_FORCE_FROM } from '@circlesfera/shared';
import { formatDate } from '../../utils/format';

/**
 * Whether the legal texts of the current version are in force at `now`:
 * from 00:00 UTC of LEGAL_TEXTS_IN_FORCE_FROM on. Before that the app
 * announces the change instead of showing it as in force.
 */
export function legalTextsInForce(now: Date = new Date()): boolean {
  return inForceFrom(LEGAL_TEXTS_IN_FORCE_FROM, now);
}

/** Whether `now` is on or after 00:00 UTC of `day` (YYYY-MM-DD). */
export function inForceFrom(day: string, now: Date = new Date()): boolean {
  return now.getTime() >= Date.parse(`${day}T00:00:00Z`);
}

/** A day of the legal texts (YYYY-MM-DD), a calendar date in the app language. */
export function legalTextsDay(day: string, language: string): string {
  return formatDate(`${day}T00:00:00Z`, language, {
    dateStyle: 'long',
    timeZone: 'UTC',
  });
}
