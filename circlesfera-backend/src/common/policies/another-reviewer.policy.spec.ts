import { describe, expect, it, vi } from 'vitest';
import { assertAnotherReviewer } from './another-reviewer.policy.js';

const staff = (other: { id: string } | null) => {
  const findFirst = vi.fn().mockResolvedValue(other);
  return { findFirst, db: { adminIdentity: { findFirst } } as never };
};

describe('assertAnotherReviewer', () => {
  it('lets anybody else decide, without looking for others', async () => {
    const { db, findFirst } = staff({ id: 'c' });
    await assertAnotherReviewer(db, 'a', 'b', 'content');
    await assertAnotherReviewer(db, null, 'b', 'content');
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('refuses the same person while somebody else can sign in and decide', async () => {
    const { db, findFirst } = staff({ id: 'b' });
    await expect(
      assertAnotherReviewer(db, 'a', 'a', 'content'),
    ).rejects.toMatchObject({ errorCode: 'APPEAL_NEEDS_ANOTHER_REVIEWER' });
    // Somebody invited who has not set up the second factor cannot sign in.
    const [{ where }] = findFirst.mock.calls[0];
    expect(where).toMatchObject({
      id: { not: 'a' },
      status: 'ACTIVE',
      totpEnabled: true,
    });
    expect(JSON.stringify(where)).toContain('["content","admins.manage"]');
  });

  it('lets the same person decide when there is nobody else', async () => {
    const { db } = staff(null);
    await expect(
      assertAnotherReviewer(db, 'a', 'a', 'appeals'),
    ).resolves.toBeUndefined();
  });
});
