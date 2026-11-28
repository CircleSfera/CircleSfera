import { AuthErrorCode, authError } from './auth.errors.js';

/**
 * A string field of a JSON body, not empty and at most `max` code units
 * long; a 400 otherwise. The bound keeps an oversized password away from
 * argon2.
 */
export function stringField(body: unknown, name: string, max: number): string {
  const value = optionalStringField(body, name, max);
  if (value === undefined) throw authError(AuthErrorCode.INVALID_REQUEST);
  return value;
}

/** The same, for a field that may be left out. */
export function optionalStringField(
  body: unknown,
  name: string,
  max: number,
): string | undefined {
  const value =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)[name]
      : undefined;
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw authError(AuthErrorCode.INVALID_REQUEST);
  }
  return value;
}
