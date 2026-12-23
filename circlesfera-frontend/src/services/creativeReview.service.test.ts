import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './api';
import { creativeReviewApi } from './creativeReview.service';

vi.mock('./api', () => ({ apiClient: { get: vi.fn(), patch: vi.fn() } }));

const client = vi.mocked(apiClient);

describe('creativeReviewApi', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads a page of the ads in a state', async () => {
    const page = { data: [], meta: { total: 0 } };
    client.get.mockResolvedValue({ data: page });
    expect(await creativeReviewApi.list('APPROVED', 2, 20)).toBe(page);
    expect(client.get).toHaveBeenCalledWith('admin/creatives', {
      params: { status: 'APPROVED', page: 2, limit: 20 },
    });
  });

  it('sends a decision about one ad', async () => {
    const decision = {
      decision: 'APPROVED',
      submittedAt: '2026-12-20T10:00:00.000Z',
    } as const;
    client.patch.mockResolvedValue({ data: { id: 'ad-1' } });
    expect(await creativeReviewApi.decide('ad-1', decision)).toEqual({
      id: 'ad-1',
    });
    expect(client.patch).toHaveBeenCalledWith('admin/creatives/ad-1', decision);
  });
});
