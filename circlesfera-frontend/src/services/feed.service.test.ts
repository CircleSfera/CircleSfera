import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './api';
import { feedApi } from './feed.service';

vi.mock('./api', () => ({ apiClient: { get: vi.fn() } }));

const id = (n: number) =>
  `3f0c1a52-7d4e-4b8a-9c21-${String(n).padStart(12, '0')}`;

describe('what plays between stories', () => {
  beforeEach(() => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { data: ['one'] } });
  });

  const asked = () =>
    vi.mocked(apiClient.get).mock.lastCall?.[1]?.params as {
      places: number;
      watching: string;
    };

  it('is asked for with the stories being watched, and answers the list', async () => {
    expect(await feedApi.getBetweenStories(2, [id(1), id(2)])).toEqual(['one']);
    expect(apiClient.get).toHaveBeenCalledWith('feed/between-stories', {
      params: { places: 2, watching: `${id(1)},${id(2)}` },
    });
  });

  it('is never asked for with a list the server refuses', async () => {
    const many = Array.from({ length: 130 }, (_, n) => id(n));
    await feedApi.getBetweenStories(1, ['not-an-id', ...many]);
    expect(asked().watching.split(',')).toEqual(many.slice(0, 100));

    await feedApi.getBetweenStories(1, ['not-an-id']);
    expect(asked()).toEqual({ places: 1 });
  });
});
