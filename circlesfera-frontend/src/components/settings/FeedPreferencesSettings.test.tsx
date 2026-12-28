import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../services';
import { usersApi } from '../../services/users.service';
import { renderWithProviders } from '../../test/test-utils';
import { refreshSuggestedPosts } from '../../utils/suggestedPosts';
import FeedPreferencesSettings from './FeedPreferencesSettings';

vi.mock('../../services', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../services/users.service', () => ({
  usersApi: {
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
  },
}));

vi.mock('../../utils/suggestedPosts', () => ({
  refreshSuggestedPosts: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('FeedPreferencesSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(usersApi.getSettings).mockResolvedValue({
      data: {
        contentPreference: 'GENERAL',
        blurSensitiveContent: true,
      },
    } as never);
    vi.mocked(usersApi.updateSettings).mockResolvedValue({} as never);
    vi.mocked(api.get).mockResolvedValue({
      data: { items: [], nextCursor: null },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads the next page of a list when its end scrolls into view', async () => {
    type Seen = (entries: { isIntersecting: boolean }[]) => void;
    const observers: Seen[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: Seen) {
          observers.push(callback);
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    vi.mocked(api.get).mockImplementation((async (
      url: string,
      config?: { params?: { cursor?: string } },
    ) => {
      if (url !== '/feed/preferences/muted-keywords') {
        return { data: { items: [], nextCursor: null } };
      }
      return config?.params?.cursor === 'after-alpha'
        ? {
            data: {
              items: [{ keyword: 'bravo', createdAt: '2026-10-18' }],
              nextCursor: null,
            },
          }
        : {
            data: {
              items: [{ keyword: 'alpha', createdAt: '2026-10-19' }],
              nextCursor: 'after-alpha',
            },
          };
    }) as never);

    renderWithProviders(<FeedPreferencesSettings />);

    expect(await screen.findByText('alpha')).toBeInTheDocument();
    expect(screen.queryByText('bravo')).not.toBeInTheDocument();

    act(() => {
      for (const seen of observers) seen([{ isIntersecting: true }]);
    });

    expect(await screen.findByText('bravo')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/feed/preferences/muted-keywords', {
      params: { cursor: 'after-alpha' },
    });
  });

  it('shows a sensitive-content toggle and no adult or 18+ language', async () => {
    const { i18n } = renderWithProviders(<FeedPreferencesSettings />);

    expect(
      await screen.findByLabelText(i18n!.t('feedPrefs.show_sensitive')),
    ).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('feedPrefs.show_sensitive_desc')),
    ).toBeInTheDocument();
    expect(screen.queryByText(/18\+/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/mature/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('persists GENERAL vs MATURE from the sensitive-content switch', async () => {
    const { i18n } = renderWithProviders(<FeedPreferencesSettings />);

    const toggle = await screen.findByLabelText(
      i18n!.t('feedPrefs.show_sensitive'),
    );
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(usersApi.updateSettings).toHaveBeenCalledWith({
        contentPreference: 'MATURE',
      });
    });
  });

  it('reads again the lists that suggest posts after a word is muted', async () => {
    vi.mocked(api.post).mockResolvedValue({} as never);
    const { i18n } = renderWithProviders(<FeedPreferencesSettings />);

    const box = await screen.findByPlaceholderText(
      i18n!.t('feedPrefs.keyword_placeholder'),
    );
    fireEvent.change(box, { target: { value: 'spoiler' } });
    fireEvent.submit(box.closest('form') as HTMLFormElement);

    await waitFor(() => expect(refreshSuggestedPosts).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith('/feed/preferences/mute-keyword', {
      keyword: 'spoiler',
    });
  });

  it('says a list did not load rather than that it is empty, and asks it again', async () => {
    vi.mocked(api.get).mockImplementation((async (url: string) => {
      if (url === '/feed/preferences/muted-keywords') throw new Error('500');
      return { data: { items: [], nextCursor: null } };
    }) as never);
    const { i18n } = renderWithProviders(<FeedPreferencesSettings />);

    const retry = await screen.findByRole('button', {
      name: i18n!.t('common.try_again'),
    });
    expect(
      screen.queryByText(i18n!.t('feedPrefs.no_keywords')),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('feedPrefs.no_authors')),
    ).toBeInTheDocument();

    vi.mocked(api.get).mockResolvedValue({
      data: {
        items: [{ keyword: 'alpha', createdAt: '2026-10-19' }],
        nextCursor: null,
      },
    });
    fireEvent.click(retry);

    expect(await screen.findByText('alpha')).toBeInTheDocument();
  });
});
