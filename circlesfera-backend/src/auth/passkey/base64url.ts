/**
 * Whether a value an answer gives can be a credential id or a challenge:
 * base64url, of the 1023 bytes WebAuthn allows an id at most. Anything else
 * is nobody's, and is not looked for: the database refuses some characters.
 */
export function isBase64Url(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,1364}$/.test(value);
}
