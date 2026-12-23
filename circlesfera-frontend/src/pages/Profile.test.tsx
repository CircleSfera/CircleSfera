import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chatApi,
  followsApi,
  highlightsApi,
  postsApi,
  profileApi,
  storiesApi,
} from '../services';
import { useStoryStore } from '../stores/storyStore';
import { renderWithProviders } from '../test/test-utils';
import Profile from './Profile';

vi.mock('../services', () => ({
  profileApi: { getProfile: vi.fn(), getMyProfile: vi.fn() },
  followsApi: { check: vi.fn(), getFollowers: vi.fn(), getFollowing: vi.fn() },
  postsApi: { getByUser: vi.fn(), getTagged: vi.fn() },
  storiesApi: { getByUser: vi.fn() },
  highlightsApi: { getProfileHighlights: vi.fn() },
  bookmarksApi: { getAll: vi.fn(), getCollections: vi.fn() },
  chatApi: { createGroup: vi.fn() },
}));
vi.mock('react-hot-toast', () => {
  const t = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: t, toast: t };
});
const seo = vi.hoisted(() => ({ props: [] as Array<{ ogImage?: string }> }));
vi.mock('../components/common/SEO', () => ({
  default: (props: { ogImage?: string }) => {
    seo.props.push(props);
    return null;
  },
}));
vi.mock('../components/profile/ProfileHeader', () => ({
  default: (props: {
    handleMessageClick: () => void;
    hasActiveStories: boolean;
    onOpenStories: () => void;
    isMe: boolean;
    setShowReportModal: (show: boolean) => void;
    setShowFollowsModal: (list: 'followers' | 'following') => void;
  }) => (
    <div>
      <span>{props.isMe ? 'own header' : 'other header'}</span>
      <button type="button" onClick={props.handleMessageClick}>
        message
      </button>
      {props.hasActiveStories && (
        <button type="button" onClick={props.onOpenStories}>
          stories
        </button>
      )}
      <button type="button" onClick={() => props.setShowReportModal(true)}>
        report
      </button>
      <button
        type="button"
        onClick={() => props.setShowFollowsModal('followers')}
      >
        followers
      </button>
      <button
        type="button"
        onClick={() => props.setShowFollowsModal('following')}
      >
        following
      </button>
    </div>
  ),
}));
vi.mock('../components/modals/ReportModal', () => ({
  default: (props: { isOpen: boolean; targetId: string }) =>
    props.isOpen ? <div>report of {props.targetId}</div> : null,
}));
vi.mock('../components/FollowersModal', () => ({
  default: (props: {
    title: string;
    users: { username: string }[];
    onClose: () => void;
  }) => (
    <div>
      {props.title}: {props.users.map((u) => u.username).join(',')}
      <button type="button" onClick={props.onClose}>
        close list
      </button>
    </div>
  ),
}));
vi.mock('../components/profile/PostGrid', () => ({
  default: ({ items }: { items: { id: string }[] }) => (
    <div>grid:{items.map((i) => i.id).join(',')}</div>
  ),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

const profileOf = (overrides: Record<string, unknown> = {}) => ({
  data: {
    id: 'prof-ana',
    username: 'ana',
    isPrivate: false,
    user: { settings: { privacyLevel: 'PUBLIC' } },
    ...overrides,
  },
});
const postsPage = {
  data: { data: [{ id: 'post-1' }], meta: { page: 1, totalPages: 1 } },
};

function renderAt(path = '/ana') {
  return renderWithProviders(
    <Routes>
      <Route path="/:username" element={<Profile />} />
    </Routes>,
    { routerProps: { initialEntries: [path] } },
  );
}

describe('Profile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(profileApi.getProfile).mockResolvedValue(profileOf() as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { username: 'me' },
    } as never);
    vi.mocked(followsApi.check).mockResolvedValue({
      data: { following: false, status: 'NONE' },
    } as never);
    vi.mocked(postsApi.getByUser).mockResolvedValue(postsPage as never);
    vi.mocked(storiesApi.getByUser).mockResolvedValue({ data: [] } as never);
    vi.mocked(highlightsApi.getProfileHighlights).mockResolvedValue({
      data: [],
    } as never);
  });

  it("shows a public account's posts", async () => {
    renderAt();

    expect(await screen.findByText('grid:post-1')).toBeInTheDocument();
    expect(screen.getByText('other header')).toBeInTheDocument();
    expect(postsApi.getByUser).toHaveBeenCalledWith('ana', 1, 18, 'POST');
  });

  it('plays the stories of the profile in the order they were published, from the first one not seen', async () => {
    vi.mocked(storiesApi.getByUser).mockResolvedValue({
      data: [
        { id: 's3', createdAt: '2026-05-03T10:00:00Z' },
        { id: 's2', createdAt: '2026-05-02T10:00:00Z' },
        { id: 's1', createdAt: '2026-05-01T10:00:00Z', isViewed: true },
      ],
    } as never);
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'stories' }));

    const { stories, initialIndex, closeStories } = useStoryStore.getState();
    expect(stories.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(initialIndex).toBe(1);
    act(closeStories);
  });

  // A stored file needs a session, which a link preview never has: the
  // page names the card the server draws for the Profile, as the server does.
  it("names the server's preview card of the Profile, never its stored picture", async () => {
    seo.props.length = 0;
    vi.mocked(profileApi.getProfile).mockResolvedValue(
      profileOf({
        avatar: 'https://circlesfera.com/uploads/avatars/ana.jpg',
      }) as never,
    );

    renderAt();

    expect(await screen.findByText('grid:post-1')).toBeInTheDocument();
    expect(seo.props.at(-1)?.ogImage).toBe(
      'https://circlesfera.com/api/v1/og-image/profile/ana',
    );
  });

  it.each([
    ['followers', 'getFollowers'],
    ['following', 'getFollowing'],
  ] as const)(
    'lists the %s of the account, and closes the list',
    async (list, call) => {
      vi.mocked(followsApi[call]).mockResolvedValue({
        data: { data: [{ username: 'eva' }], nextCursor: undefined },
      } as never);
      renderAt();

      fireEvent.click(await screen.findByRole('button', { name: list }));

      expect(await screen.findByText(`${list}: eva`)).toBeInTheDocument();
      expect(followsApi[call]).toHaveBeenCalledWith('ana', undefined);
      fireEvent.click(screen.getByRole('button', { name: 'close list' }));
      await waitFor(() =>
        expect(screen.queryByText(`${list}: eva`)).not.toBeInTheDocument(),
      );
    },
  );

  it('reports the Profile itself, never the person behind it', async () => {
    renderAt();

    fireEvent.click(await screen.findByRole('button', { name: 'report' }));

    expect(await screen.findByText('report of prof-ana')).toBeInTheDocument();
  });

  it('keeps a private account closed to non-followers and asks for nothing private', async () => {
    vi.mocked(profileApi.getProfile).mockResolvedValue(
      profileOf({ isPrivate: true }) as never,
    );
    const { i18n } = renderAt();

    expect(
      await screen.findByText(i18n!.t('profile.private.title')),
    ).toBeInTheDocument();
    await waitFor(() => expect(followsApi.check).toHaveBeenCalled());
    expect(postsApi.getByUser).not.toHaveBeenCalled();
    expect(storiesApi.getByUser).not.toHaveBeenCalled();
    expect(highlightsApi.getProfileHighlights).not.toHaveBeenCalled();
  });

  it('opens a private account to its followers', async () => {
    vi.mocked(profileApi.getProfile).mockResolvedValue(
      profileOf({ user: { settings: { privacyLevel: 'PRIVATE' } } }) as never,
    );
    vi.mocked(followsApi.check).mockResolvedValue({
      data: { following: true, status: 'ACCEPTED' },
    } as never);
    renderAt();

    expect(await screen.findByText('grid:post-1')).toBeInTheDocument();
  });

  it('shows only the blocked notice across a block', async () => {
    vi.mocked(followsApi.check).mockResolvedValue({
      data: { following: false, status: 'BLOCKED' },
    } as never);
    const { i18n } = renderAt();

    expect(
      await screen.findByText(i18n!.t('profile.blocked.title')),
    ).toBeInTheDocument();
    expect(screen.queryByText('other header')).not.toBeInTheDocument();
    expect(highlightsApi.getProfileHighlights).not.toHaveBeenCalled();
  });

  it('on its own profile the account sees its own header and never checks following itself', async () => {
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { username: 'ana' },
    } as never);
    renderAt();

    expect(await screen.findByText('own header')).toBeInTheDocument();
    expect(followsApi.check).not.toHaveBeenCalled();
  });

  it('opens a conversation with the account', async () => {
    vi.mocked(chatApi.createGroup).mockResolvedValue({
      data: { id: 'conv-1' },
    } as never);
    renderAt();

    fireEvent.click(await screen.findByRole('button', { name: 'message' }));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('/direct/inbox/t/conv-1'),
    );
    expect(chatApi.createGroup).toHaveBeenCalledWith({
      participantIds: ['prof-ana'],
    });
  });

  it('explains a failed conversation, but not a reached message-request cap (it has its own notice)', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    vi.mocked(chatApi.createGroup)
      .mockRejectedValueOnce(
        Object.assign(new Error('x'), { status: 500, data: {} }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('cap'), {
          status: 429,
          data: { errorCode: 'ACTION_LIMIT_REACHED' },
        }),
      );
    const { i18n } = renderAt();
    const button = await screen.findByRole('button', { name: 'message' });

    fireEvent.click(button);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('profile.messages.chat_error'),
      ),
    );
    fireEvent.click(button);
    await waitFor(() => expect(chatApi.createGroup).toHaveBeenCalledTimes(2));
    expect(toast.error).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('says when the account takes no message requests', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    vi.mocked(chatApi.createGroup).mockRejectedValueOnce(
      Object.assign(new Error('off'), {
        status: 403,
        data: { errorCode: 'MESSAGE_REQUESTS_OFF' },
      }),
    );
    const { i18n } = renderAt();

    fireEvent.click(await screen.findByRole('button', { name: 'message' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('errors.codes.MESSAGE_REQUESTS_OFF'),
      ),
    );
    expect(navigate).not.toHaveBeenCalledWith(
      expect.stringContaining('/direct/inbox/t/'),
    );
    consoleError.mockRestore();
  });

  it('never shows the private notice on a public account while the follow check loads', async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(followsApi.check).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    const { i18n } = renderAt();

    await screen.findByText('other header');
    expect(
      screen.queryByText(i18n!.t('profile.private.title')),
    ).not.toBeInTheDocument();
    expect(postsApi.getByUser).not.toHaveBeenCalled();

    answer({ data: { following: false, status: 'NONE' } });
    expect(await screen.findByText('grid:post-1')).toBeInTheDocument();
  });
});
