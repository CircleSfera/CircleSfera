import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test/test-utils';
import { initialsAvatarUrl } from '../utils/initialsAvatar';
import StoryList from './StoryList';

vi.mock('../stores/authStore', () => ({
  useAuthStore: (
    selector: (s: { profile: { id: string; username: string } }) => unknown,
  ) => selector({ profile: { id: 'me', username: 'laura_mar' } }),
}));

const openStories = vi.hoisted(() => vi.fn());
vi.mock('../stores/storyStore', () => ({
  useStoryStore: (selector: (s: { openStories: () => void }) => unknown) =>
    selector({ openStories }),
}));

vi.mock('../services', () => ({
  storiesApi: {
    getAll: vi.fn(),
  },
  liveApi: {
    getActiveStreams: vi.fn(),
  },
}));

import { liveApi, storiesApi } from '../services';

describe('StoryList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(storiesApi.getAll).mockResolvedValue({ data: [] } as never);
    vi.mocked(liveApi.getActiveStreams).mockResolvedValue([] as never);
  });

  it('shows Your story from the catalog, not Spanish', async () => {
    const { i18n } = renderWithProviders(<StoryList />);

    await waitFor(() => {
      expect(screen.getByText(i18n!.t('story.yours'))).toBeInTheDocument();
    });
    expect(i18n!.t('story.yours')).toBe('Your story');
    expect(screen.queryByText('Tu story')).not.toBeInTheDocument();
  });

  it('uses Spanish add-story label', async () => {
    const { i18n } = renderWithProviders(<StoryList />, { lng: 'es' });

    await waitFor(() => {
      expect(screen.getByText(i18n!.t('story.yours'))).toBeInTheDocument();
    });
    expect(i18n!.t('story.yours')).toBe('Tu historia');
  });

  const story = (id: string, profileId: string, hour: number, over = {}) => ({
    id,
    profileId,
    profile: {
      id: profileId,
      username: profileId === 'me' ? 'laura_mar' : profileId,
    },
    createdAt: new Date(Date.UTC(2026, 4, 1, hour)).toISOString(),
    ...over,
  });

  it('shows one’s own initials on one’s own circle, not the ones of its text', async () => {
    vi.mocked(storiesApi.getAll).mockResolvedValue({
      data: [story('m1', 'me', 9)],
    } as never);
    renderWithProviders(<StoryList />, { lng: 'es' });

    const own = await screen.findByRole('button', { name: 'Tu historia' });
    expect(own.querySelector('img')).toHaveAttribute(
      'src',
      initialsAvatarUrl('laura_mar'),
    );
  });

  it('opens the stories of a person in the order they were published, at the first one not seen', async () => {
    // The newest first, as the server gives them.
    vi.mocked(storiesApi.getAll).mockResolvedValue({
      data: [
        story('b3', 'bea', 12),
        story('c2', 'carla', 11, { isViewed: true }),
        story('b2', 'bea', 10),
        story('b1', 'bea', 8, { isViewed: true }),
        story('c1', 'carla', 7, { isViewed: true }),
      ],
    } as never);
    renderWithProviders(<StoryList />, { lng: 'es' });
    const played = () => {
      const [list, index] = openStories.mock.lastCall as [
        { id: string }[],
        number,
      ];
      return { list: list.map((s) => s.id), from: list[index].id };
    };
    const list = ['b1', 'b2', 'b3', 'c1', 'c2'];

    fireEvent.click(
      await screen.findByRole('button', { name: 'Ver historias de bea' }),
    );
    expect(played()).toEqual({ list, from: 'b2' });

    // All seen: from the first.
    fireEvent.click(
      screen.getByRole('button', { name: 'Ver historias de carla' }),
    );
    expect(played()).toEqual({ list, from: 'c1' });
  });
});
