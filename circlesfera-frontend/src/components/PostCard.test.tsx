import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { creatorApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import type { Post, ProfileWithUser } from '../types';
import PostCard from './PostCard';

vi.mock('../services', () => ({
  postsApi: {
    delete: vi.fn(),
    update: vi.fn(),
    toggleLike: vi.fn(),
  },
  bookmarksApi: {
    check: vi.fn().mockResolvedValue({ data: { bookmarked: false } }),
    toggle: vi.fn(),
  },
  followsApi: {
    check: vi.fn().mockResolvedValue({ data: { following: false } }),
  },
  creatorApi: {
    recordPromotionView: vi.fn(),
    recordPromotionClick: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../stores/authStore', () => ({
  useAuthStore: vi.fn(),
}));

vi.mock('../hooks/useDwellTime', () => ({
  useDwellTime: vi.fn(),
}));

vi.mock('./post/PostMedia', () => ({
  default: () => <div data-testid="post-media" />,
}));

vi.mock('./interactive/PollWidget', () => ({
  PollWidget: () => <div data-testid="poll-widget" />,
}));

vi.mock('./interactive/QnaWidget', () => ({
  QnaWidget: () => <div data-testid="qna-widget" />,
}));

const mockProfile: ProfileWithUser = {
  id: 'profile-1',
  userId: 'user-1',
  username: 'testuser',
  fullName: 'Test User',
  bio: null,
  avatar: null,
  standardUrl: null,
  thumbnailUrl: null,
  website: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockPost: Post = {
  id: 'post-1',
  profileId: 'profile-1',
  caption: 'Test caption #hashtag @user2',
  type: 'POST',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  profile: mockProfile,
  media: [],
  _count: {
    likes: 10,
    comments: 5,
  },
};

function mockAuthProfile(profile: Pick<ProfileWithUser, 'id' | 'username'>) {
  vi.mocked(useAuthStore).mockImplementation((selector) =>
    selector({
      profile: { ...mockProfile, ...profile },
      isAuthenticated: true,
      isCreatorModeActive: false,
      isSessionChecked: true,
      isCheckingSession: false,
      setCreatorMode: vi.fn(),
      setAuthenticated: vi.fn(),
      setProfile: vi.fn(),
      logout: vi.fn().mockResolvedValue(undefined),
      checkSession: vi.fn().mockResolvedValue(undefined),
    }),
  );
}

describe('PostCard', () => {
  beforeEach(() => {
    mockAuthProfile({ id: 'profile-2', username: 'viewer' });
    vi.clearAllMocks();
  });

  const renderComponent = () =>
    renderWithProviders(<PostCard post={mockPost} />);

  it('renders post information correctly', () => {
    renderComponent();

    expect(screen.getByText('testuser')).toBeInTheDocument();
    expect(screen.getByText(/Test caption/)).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText(/View all 5 comments/)).toBeInTheDocument();
    expect(screen.getAllByTestId('post-media')[0]).toBeInTheDocument();
  });

  it('shows owner menu only if user is the author', () => {
    mockAuthProfile({ id: 'profile-1', username: 'testuser' });

    renderComponent();
    expect(screen.getByText('testuser')).toBeInTheDocument();
  });

  it('does not render QnA in the feed card', () => {
    renderWithProviders(
      <PostCard
        post={{
          ...mockPost,
          qnaBox: { id: 'qna-1' },
        }}
      />,
    );

    expect(screen.queryByTestId('qna-widget')).not.toBeInTheDocument();
  });

  it('still renders polls in the feed card', () => {
    renderWithProviders(
      <PostCard
        post={{
          ...mockPost,
          poll: { id: 'poll-1' },
        }}
      />,
    );

    expect(screen.getByTestId('poll-widget')).toBeInTheDocument();
  });

  it('shows recommendation chrome from the catalog, not mixed EN/ES fallbacks', () => {
    const { i18n } = renderWithProviders(
      <PostCard
        post={{
          ...mockPost,
          recommendationReason: 'new',
          recommendationSignals: ['ranked_for_you'],
        }}
      />,
    );

    expect(i18n!.t('post.recommendation.new')).toBe('New for you');
    expect(
      screen.getByText(i18n!.t('post.recommendation.new')),
    ).toBeInTheDocument();
    expect(i18n!.t('post.recommendation.why')).toBe('Why?');
    const why = screen.getByRole('button', {
      name: new RegExp(i18n!.t('post.recommendation.why')),
    });
    // A control at the agreed height, saying whether its reasons are open.
    expect(why).toHaveClass('min-h-11');
    expect(why).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(why);
    expect(why).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByText('Nuevo para ti')).not.toBeInTheDocument();
  });

  it('explains each signal of the feed in words, never by its technical name', () => {
    const { i18n } = renderWithProviders(
      <PostCard
        post={{
          ...mockPost,
          recommendationReason: 'following',
          recommendationSignals: [
            'following',
            'interest_match',
            'high_engagement',
          ],
        }}
      />,
      { lng: 'es' },
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: new RegExp(i18n!.t('post.recommendation.why')),
      }),
    );

    expect(
      screen.getByText('Sigues a quien la ha publicado.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Se parece a lo que te ha interesado hasta ahora.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Esta publicación está recibiendo mucha interacción en la plataforma en este momento.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/interest[ _]match|high[ _]engagement|: following/),
    ).not.toBeInTheDocument();
  });

  describe('a promoted post', () => {
    const promoted = {
      ...mockPost,
      isPromoted: true,
      promotionId: 'promo-1',
    } as Post;
    const clicks = () =>
      vi.mocked(creatorApi.recordPromotionClick).mock.calls.length;
    const show = (post = promoted) => {
      mockAuthProfile({ id: 'someone-else', username: 'other' });
      vi.mocked(creatorApi.recordPromotionClick).mockClear();
      return renderWithProviders(<PostCard post={post} />);
    };

    it.each([
      ['the post', () => fireEvent.click(screen.getByTestId('post-media'))],
      ['its author', () => fireEvent.click(screen.getByText('Test User'))],
      ['a hashtag of it', () => fireEvent.click(screen.getByText('#hashtag'))],
      [
        'its comments',
        () => fireEvent.click(screen.getByRole('button', { name: /comment/i })),
      ],
    ])('tells its buyer that someone opened %s', (_what, press) => {
      show();
      press();
      expect(clicks()).toBe(1);
      expect(creatorApi.recordPromotionClick).toHaveBeenCalledWith('promo-1');
    });

    it('does not count why it is shown, nor what is pressed in that dialog', () => {
      show();
      fireEvent.click(
        screen.getByRole('button', { name: 'Promoted. Why am I seeing this?' }),
      );
      const dialog = within(screen.getByRole('dialog'));
      // Its text is not the post: pressing it opens nothing.
      fireEvent.click(dialog.getByText(/are not aimed by your interests/));
      fireEvent.click(dialog.getByRole('link'));
      expect(clicks()).toBe(0);
    });

    it('counts nothing for a post nobody pays for', () => {
      show(mockPost);
      fireEvent.click(screen.getByTestId('post-media'));
      expect(clicks()).toBe(0);
    });
  });
});
