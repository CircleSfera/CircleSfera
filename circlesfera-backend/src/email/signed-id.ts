import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The token of a link in an email: the id of what the link acts on, signed,
 * so that it works without signing in and nobody can make one for someone
 * else. It does not expire: an email kept in a mailbox must still let its
 * reader leave. A token of one purpose is never valid for another, since each
 * has a key of its own, made from the server secret.
 */
export abstract class SignedId {
  private readonly key: Buffer | null;

  protected constructor(serverSecret: string | undefined, purpose: string) {
    const secret = serverSecret?.trim();
    this.key = secret
      ? createHmac('sha256', secret).update(purpose).digest()
      : null;
  }

  private signature(id: string): string {
    if (!this.key) throw new Error('JWT_SECRET is not set');
    return createHmac('sha256', this.key).update(id).digest('base64url');
  }

  tokenFor(id: string): string {
    return `${Buffer.from(id).toString('base64url')}.${this.signature(id)}`;
  }

  /** The id a token was made for, or nothing when it is not genuine. */
  verify(token: unknown): string | null {
    if (!this.key || typeof token !== 'string' || token.length > 256) {
      return null;
    }
    const [encoded, signature, ...rest] = token.split('.');
    if (!encoded || !signature || rest.length > 0) return null;
    const id = Buffer.from(encoded, 'base64url').toString('utf8');
    if (!id) return null;
    const expected = Buffer.from(this.signature(id));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return null;
    }
    return id;
  }
}

/**
 * The token of a link that posted by its page comes in the body, and posted
 * by a mail client's one-click unsubscribe (RFC 8058) in the query.
 */
export function tokenOfLink(queryToken: unknown, body: unknown): unknown {
  const bodyToken =
    body && typeof body === 'object'
      ? (body as Record<string, unknown>).token
      : undefined;
  return bodyToken ?? queryToken;
}
