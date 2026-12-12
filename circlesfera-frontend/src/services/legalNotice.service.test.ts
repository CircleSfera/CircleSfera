import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('./api', () => ({ apiClient: client }));

import { legalNoticeApi } from './legalNotice.service';

describe('legalNoticeApi', () => {
  beforeEach(() => {
    client.post
      .mockReset()
      .mockResolvedValue({ data: { legalNoticeSeenVersion: '2026-12-05' } });
  });

  it('records that the session’s own account saw the notice', async () => {
    await expect(legalNoticeApi.markSeen()).resolves.toEqual({
      legalNoticeSeenVersion: '2026-12-05',
    });

    expect(client.post).toHaveBeenCalledWith('users/me/legal-notice-seen');
  });
});
