import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../services';
import { placementsApi } from '../../services/placements.service';
import { postsApi } from '../../services/posts.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import type { Post, Profile } from '../../types';
import WhySeeingDialog from './WhySeeingDialog';

vi.mock('../../services/posts.service', () => ({
  postsApi: { getWhy: vi.fn() },
}));

vi.mock('../../services', () => ({ api: { post: vi.fn() } }));
vi.mock('../../services/placements.service', () => ({
  HIDDEN_ADVERTISERS_QUERY_KEY: ['hidden-advertisers'],
  placementsApi: { hide: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const post = (over: Partial<Post> = {}) =>
  ({
    id: 'post-1',
    profileId: 'profile-1',
    profile: { id: 'profile-1', username: 'ana' },
    ...over,
  }) as Post;
const reply = (reasons: unknown[]) => ({ data: { reasons } }) as never;

describe('WhySeeingDialog', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists the reasons the server gives, in words, and how recommendations work', async () => {
    vi.mocked(postsApi.getWhy).mockResolvedValue(
      reply([
        { code: 'following', username: 'ana' },
        { code: 'close_friend', username: 'ben' },
        { code: 'similar_content' },
        { code: 'popular' },
        { code: 'new' },
      ]),
    );
    const { i18n } = renderWithProviders(
      <WhySeeingDialog post={post()} isOpen onClose={vi.fn()} />,
    );

    expect(await screen.findByText('You follow @ana.')).toBeInTheDocument();
    expect(
      screen.getByText('@ben is in your close friends.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('post.why_seeing.similar_content')),
    ).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('post.why_seeing.how')),
    ).toBeInTheDocument();
    expect(postsApi.getWhy).toHaveBeenCalledWith('post-1', undefined);
    // The general explanation leads to the help centre's article.
    expect(
      screen.getByRole('link', { name: 'How your feed works' }),
    ).toHaveAttribute('href', '/help/how-your-feed-works');
  });

  it('explains a promotion with who paid and where it is aimed', async () => {
    vi.mocked(postsApi.getWhy).mockResolvedValue(
      reply([
        {
          code: 'promoted',
          username: 'shop',
          countries: ['ES'],
          languages: ['en'],
        },
      ]),
    );
    renderWithProviders(
      <WhySeeingDialog post={post()} isOpen onClose={vi.fn()} />,
    );

    expect(
      await screen.findByText(/@shop .*Spain.*in English/),
    ).toBeInTheDocument();
  });

  it('says so when there is no specific reason', async () => {
    vi.mocked(postsApi.getWhy).mockResolvedValue(reply([]));
    const { i18n } = renderWithProviders(
      <WhySeeingDialog post={post()} isOpen onClose={vi.fn()} />,
    );

    expect(
      await screen.findByText(i18n!.t('post.why_seeing.none')),
    ).toBeInTheDocument();
  });

  it('says when it cannot load, and tries again', async () => {
    vi.mocked(postsApi.getWhy)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(reply([{ code: 'new' }]));
    const { i18n } = renderWithProviders(
      <WhySeeingDialog post={post()} isOpen onClose={vi.fn()} />,
    );

    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('post.why_seeing.retry'),
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByText(i18n!.t('post.why_seeing.new')),
      ).toBeInTheDocument(),
    );
  });

  it('asks for the reasons of the place it was seen in', async () => {
    vi.mocked(postsApi.getWhy).mockResolvedValue(
      reply([{ code: 'newest_first' }]),
    );
    renderWithProviders(
      <WhySeeingDialog post={post()} place="FRAMES" isOpen onClose={vi.fn()} />,
    );

    expect(
      await screen.findByText('In Frames the newest come first.'),
    ).toBeInTheDocument();
    expect(postsApi.getWhy).toHaveBeenCalledWith('post-1', 'FRAMES');
  });

  describe('saying no to more like it', () => {
    const show = async (over: Partial<Post> = {}, code = 'new') => {
      vi.mocked(postsApi.getWhy).mockResolvedValue(reply([{ code }]));
      const onClose = vi.fn();
      renderWithProviders(
        <WhySeeingDialog post={post(over)} isOpen onClose={onClose} />,
      );
      await screen.findByRole('link', { name: 'How your feed works' });
      return onClose;
    };
    const press = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name }));

    it.each([
      ['Not interested', '/feed/preferences/hide-post/post-1'],
      ['Hide author', '/feed/preferences/hide-author/profile-1'],
    ])('does it and closes: %s', async (name, path) => {
      vi.mocked(api.post).mockResolvedValue({} as never);
      const onClose = await show();
      press(name);

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(api.post).toHaveBeenCalledWith(path);
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it('mutes the word the person writes', async () => {
      vi.mocked(api.post).mockResolvedValue({} as never);
      const onClose = await show();
      press('Mute a word');
      const send = screen.getByRole('button', { name: 'Mute' });
      expect(send).toBeDisabled();
      fireEvent.change(screen.getByLabelText('Word you do not want to see'), {
        target: { value: ' spoiler ' },
      });
      fireEvent.click(send);

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(api.post).toHaveBeenCalledWith('/feed/preferences/mute-keyword', {
        keyword: 'spoiler',
      });
    });

    it('stays open, and says so, when it could not be done', async () => {
      vi.mocked(api.post).mockRejectedValue(new Error('down'));
      const onClose = await show();
      press('Not interested');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Could not hide post'),
      );
      expect(onClose).not.toHaveBeenCalled();
      expect(
        screen.getByRole('button', { name: 'Not interested' }),
      ).toBeEnabled();
    });

    it('offers to hide all the author pays for when the post is paid for', async () => {
      vi.mocked(placementsApi.hide).mockResolvedValue({} as never);
      const onClose = await show({ isPromoted: true });
      expect(
        screen.queryByRole('button', { name: 'Hide author' }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Ads' })).toHaveAttribute(
        'href',
        '/accounts/ads',
      );
      press('Hide ads from ana');

      await waitFor(() =>
        expect(placementsApi.hide).toHaveBeenCalledWith('profile-1'),
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('says where to undo it', async () => {
      await show();
      expect(
        screen.getByRole('link', { name: 'Feed Preferences' }),
      ).toHaveAttribute('href', '/accounts/feed_prefs');
    });

    it('offers nothing of the kind to a team member, who cannot change it', async () => {
      useAuthStore.setState({
        profile: { id: 'shop', memberRole: 'EDITOR' } as unknown as Profile,
      });
      try {
        await show();
        expect(
          screen.queryByRole('button', { name: 'Not interested' }),
        ).not.toBeInTheDocument();
      } finally {
        useAuthStore.setState({ profile: null });
      }
    });

    it('offers nothing of the kind on a post of their own', async () => {
      await show({}, 'own');
      expect(
        screen.queryByRole('button', { name: 'Not interested' }),
      ).not.toBeInTheDocument();
    });
  });

  it('asks nothing while closed', () => {
    renderWithProviders(
      <WhySeeingDialog post={post()} isOpen={false} onClose={vi.fn()} />,
    );
    expect(postsApi.getWhy).not.toHaveBeenCalled();
  });
});
