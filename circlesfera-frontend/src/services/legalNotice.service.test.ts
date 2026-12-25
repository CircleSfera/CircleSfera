import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('./api', () => ({ apiClient: client }));

import { legalNoticeApi } from './legalNotice.service';

describe('legalNoticeApi', () => {
  beforeEach(() => {
    client.post.mockReset().mockResolvedValue({
      data: {
        legalNoticeSeenVersion: '2026-12-27',
        legalNoticeSeen: '2026-12-27#3',
      },
    });
  });

  // The server records only the version when the app does not say which
  // notice it showed (an app bundle from before the notice's revisions).
  it('records that the session’s own account saw the notice in its latest revision', async () => {
    await expect(legalNoticeApi.markSeen()).resolves.toEqual({
      legalNoticeSeenVersion: '2026-12-27',
      legalNoticeSeen: '2026-12-27#3',
    });

    expect(client.post).toHaveBeenCalledWith('users/me/legal-notice-seen', {
      seen: '2026-12-27#3',
    });
  });
});
