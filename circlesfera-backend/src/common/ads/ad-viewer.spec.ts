import { describe, expect, it, vi } from 'vitest';
import { mayBeShownAds } from './ad-viewer.js';

describe('mayBeShownAds', () => {
  const born = new Date('1990-01-01');
  it.each([
    ['a person 18 or older', { dateOfBirth: born, botLabeledAt: null }, true],
    ['nobody with no date of birth', { dateOfBirth: null }, false],
    ['nobody under 18', { dateOfBirth: new Date() }, false],
    [
      'no account labelled as automated',
      { dateOfBirth: born, botLabeledAt: new Date() },
      false,
    ],
    ['no account that is gone', null, false],
  ])('shows them to %s', async (_who, user, expected) => {
    const prisma = { user: { findUnique: vi.fn().mockResolvedValue(user) } };
    await expect(mayBeShownAds(prisma as never, 'someone')).resolves.toBe(
      expected,
    );
  });
});
