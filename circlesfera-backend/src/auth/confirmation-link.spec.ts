import { afterEach, describe, expect, it, vi } from 'vitest';
import { newConfirmationLink } from './confirmation-link.js';

describe('newConfirmationLink', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('works for seven days and is never the same twice', () => {
    vi.useFakeTimers({ now: new Date('2026-03-01T10:00:00Z') });
    const link = newConfirmationLink();

    expect(link.verificationTokenExpires).toEqual(
      new Date('2026-03-08T10:00:00Z'),
    );
    expect(link.verificationToken).toMatch(/^[0-9a-f]{64}$/);
    expect(newConfirmationLink().verificationToken).not.toBe(
      link.verificationToken,
    );
  });
});
