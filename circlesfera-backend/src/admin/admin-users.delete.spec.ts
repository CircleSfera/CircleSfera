import { describe, expect, it, vi } from 'vitest';
import { adminUserServices } from './testing/admin-user-services.js';

// Staff deleting an account goes through the account erasure, never a direct
// delete of the row: the erasure handles the account's files, its Stripe
// subscriptions, its events and the admins of its groups.
describe('AdminAccountStateService: deleting an account', () => {
  it('erases it through the account erasure, logs the action and never deletes the row itself', async () => {
    const at = new Date('2026-10-26T19:00:00.000Z');
    const prisma = {
      user: { delete: vi.fn() },
      adminAuditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const accountErasure = { eraseNow: vi.fn().mockResolvedValue(at) };
    const { record, accountState } = adminUserServices({
      prisma,
      accountErasure,
    });
    const logAction = vi
      .spyOn(record, 'logAction')
      .mockResolvedValue(undefined as never);

    await expect(accountState.deleteUser('admin-1', 'user-1')).resolves.toEqual(
      {
        success: true,
        scheduledDeletionAt: at,
      },
    );

    expect(accountErasure.eraseNow).toHaveBeenCalledWith('user-1');
    expect(prisma.user.delete).not.toHaveBeenCalled();
    expect(logAction).toHaveBeenCalledWith(
      'admin-1',
      expect.anything(),
      'user',
      'user-1',
      'Full account deletion',
    );
  });
});
