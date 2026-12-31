import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatApi, creatorApi, reportsApi, storiesApi } from '../services';
import { apiClient } from '../services/api';
import { creatorApi as promotionsApi } from '../services/creator.service';
import { feedApi } from '../services/feed.service';
import { placementsApi } from '../services/placements.service';
import { renderWithProviders } from '../test/test-utils';
import type { Post, PromotedStory, Story } from '../types';
import { logger } from '../utils/logger';
import { useTabLeftBehind } from '../utils/sharedSession';
import StoryViewer from './StoryViewer';

/** Who is watching, and whether the app they use sells anything. */
const me = vi.hoisted(() => ({
  profile: { id: 'me' } as { id: string; accountType?: string },
  onTheWeb: true,
}));
vi.mock('../stores/authStore', () => ({
  useAuthStore: (selector: (s: { profile: typeof me.profile }) => unknown) =>
    selector({ profile: me.profile }),
}));
vi.mock('../utils/sellsInApp', () => ({ sellsInApp: () => me.onTheWeb }));
vi.mock('../services/creator.service', async (original) => ({
  ...(await original<typeof import('../services/creator.service')>()),
  creatorApi: {
    getPromotionsOnSale: vi.fn(),
    getPromotionAudience: vi.fn(() => new Promise(() => {})),
  },
}));

vi.mock('../services', () => ({
  storiesApi: {
    markViewed: vi.fn(),
    getReactions: vi.fn(),
    addReaction: vi.fn(),
    getViews: vi.fn(),
    delete: vi.fn(),
  },
  chatApi: { sendMessage: vi.fn() },
  creatorApi: { recordPromotionView: vi.fn(), recordPromotionClick: vi.fn() },
  reportsApi: { create: vi.fn() },
}));

vi.mock('../services/api', () => ({ apiClient: { get: vi.fn() } }));

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

vi.mock('react-hot-toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

/** What the viewer drives of the video of a story. */
const player = vi.hoisted(() => ({
  play: vi.fn(() => Promise.resolve()),
  pause: vi.fn(),
  muted: false,
  /** The video starts by itself, as when it has loaded. */
  starts: () => {},
}));
vi.mock('./common/HlsVideoPlayer', async () => {
  const { useImperativeHandle } = await import('react');
  return {
    default: ({
      src,
      ref,
      onPlay,
      muted,
    }: {
      src: string;
      muted?: boolean;
      ref?: React.Ref<unknown>;
      onPlay?: (event: { currentTarget: unknown }) => void;
    }) => {
      useImperativeHandle(ref, () => {
        player.muted = !!muted;
        return player;
      });
      player.starts = () => onPlay?.({ currentTarget: player });
      return <div data-testid="story-video" data-src={src} />;
    },
  };
});
vi.mock('./UserAvatar', () => ({ default: () => null }));
vi.mock('./VerificationBadge', () => ({ default: () => null }));
vi.mock('./interactive/PollWidget', () => ({
  PollWidget: ({
    pollId,
    stickerId,
  }: {
    pollId?: string;
    stickerId?: string;
  }) => (
    <div data-testid="poll">{stickerId ? `sticker:${stickerId}` : pollId}</div>
  ),
}));
vi.mock('./interactive/QnaWidget', () => ({
  QnaWidget: ({
    qnaBoxId,
    stickerId,
    prompt,
  }: {
    qnaBoxId?: string;
    stickerId?: string;
    prompt?: string;
  }) => (
    <div data-testid="qna">
      {stickerId ? `sticker:${stickerId}:${prompt}` : qnaBoxId}
    </div>
  ),
}));
vi.mock('./interactive/CountdownWidget', () => ({
  CountdownWidget: ({
    stickerId,
    isAuthor,
  }: {
    stickerId: string;
    isAuthor?: boolean;
  }) => (
    <div data-testid="countdown">
      {stickerId}:{isAuthor ? 'author' : 'viewer'}
    </div>
  ),
}));

function story(id: string, over: Partial<Story> = {}): Story {
  return {
    id,
    profileId: 'author',
    url: `https://media.test/${id}.jpg`,
    mediaType: 'image',
    createdAt: new Date().toISOString(),
    profile: { id: 'author', username: 'ana' },
    ...over,
  } as Story;
}

const reactionsOf = (rows: unknown[]) =>
  ({ data: { data: rows } }) as Awaited<
    ReturnType<typeof storiesApi.getReactions>
  >;

/**
 * Lets the requests the viewer makes for the story on screen (its view and
 * its reactions) come back.
 */
const settle = () => act(async () => {});

/** Opens the viewer, and lets the requests of its first story come back. */
async function show(stories: Story[], initialIndex = 0, adsBetween = false) {
  const onClose = vi.fn();
  const view = renderWithProviders(
    <StoryViewer
      stories={stories}
      initialIndex={initialIndex}
      onClose={onClose}
      adsBetween={adsBetween}
    />,
  );
  await settle();
  return { onClose, ...view };
}

/** A tap on the story, at a point of a 300 px wide stage. */
function tapAt(x: number) {
  const stage = document.querySelector<HTMLElement>(
    '[data-content-shell="playback"] .z-30',
  );
  if (!stage) throw new Error('no tap area');
  stage.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
  fireEvent.pointerDown(stage, { clientX: x });
  fireEvent.pointerUp(stage, { clientX: x });
}

const position = () => screen.getByText(/^Story \d+ of \d+/).textContent;

describe('StoryViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(storiesApi.markViewed).mockResolvedValue({} as never);
    vi.mocked(storiesApi.getReactions).mockResolvedValue(reactionsOf([]));
    vi.mocked(storiesApi.addReaction).mockResolvedValue({} as never);
    vi.mocked(storiesApi.delete).mockResolvedValue({} as never);
    vi.mocked(chatApi.sendMessage).mockResolvedValue({} as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("someone else's story", () => {
    it('records the view and offers a reply and a like', async () => {
      await show([story('s1')]);

      await waitFor(() =>
        expect(storiesApi.markViewed).toHaveBeenCalledWith('s1'),
      );
      expect(screen.getByText('ana')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Reply...')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Delete this story' }),
      ).not.toBeInTheDocument();
    });

    it('sends the reply as a message about that story', async () => {
      const user = userEvent.setup();
      await show([story('s1')]);

      const send = screen.getByRole('button', { name: 'Send reply' });
      expect(send).toBeDisabled();

      await user.type(screen.getByPlaceholderText('Reply...'), 'Nice one');
      await user.click(send);

      expect(chatApi.sendMessage).toHaveBeenCalledWith({
        recipientId: 'author',
        content: 'Nice one',
        storyId: 's1',
      });
      expect(await screen.findByPlaceholderText('Sent!')).toHaveValue('');
    });

    it('does not send a reply made only of spaces', async () => {
      const user = userEvent.setup();
      await show([story('s1')]);

      await user.type(screen.getByPlaceholderText('Reply...'), '   {Enter}');

      expect(chatApi.sendMessage).not.toHaveBeenCalled();
    });

    it('keeps the text when the reply cannot be sent', async () => {
      const user = userEvent.setup();
      const failure = new Error('offline');
      vi.mocked(chatApi.sendMessage).mockRejectedValue(failure);
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      await show([story('s1')]);

      await user.type(screen.getByPlaceholderText('Reply...'), 'Hello{Enter}');

      await waitFor(() =>
        expect(log).toHaveBeenCalledWith('Failed to send story reply', failure),
      );
      expect(chatApi.sendMessage).toHaveBeenCalled();
      expect(screen.getByPlaceholderText('Reply...')).toHaveValue('Hello');
    });

    it('tells who likes or answers a story that ended on screen, keeps what they wrote and goes on', async () => {
      const user = userEvent.setup();
      const gone = Object.assign(new Error('Story not found'), {
        status: 404,
        data: { errorCode: 'STORY_NOT_FOUND' },
      });
      vi.mocked(storiesApi.markViewed).mockRejectedValue(gone);
      vi.mocked(storiesApi.getReactions).mockRejectedValue(gone);
      vi.mocked(storiesApi.addReaction).mockRejectedValue(gone);
      vi.mocked(chatApi.sendMessage).mockRejectedValue(gone);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await show([story('s1'), story('s2')]);

      // Its view and its reactions are nothing the person asked for.
      expect(toast.error).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Like story' }));
      await settle();
      expect(toast.error).toHaveBeenCalledTimes(1);
      await user.type(screen.getByPlaceholderText('Reply...'), 'Hello{Enter}');
      await settle();

      expect(chatApi.sendMessage).toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledTimes(2);
      expect(toast.error).toHaveBeenLastCalledWith(
        'This story is no longer available.',
        { id: 'story-gone' },
      );
      expect(screen.getByPlaceholderText('Reply...')).toHaveValue('Hello');
      expect(position()).toMatch(/^Story 1 of 2/);
      tapAt(280);
      await waitFor(() => expect(position()).toMatch(/^Story 2 of 2/));
    });

    it('stops the timer of the reaction burst when the viewer closes', async () => {
      const clear = vi.spyOn(globalThis, 'clearTimeout');
      const user = userEvent.setup();
      const { unmount } = await show([story('s1')]);
      await waitFor(() =>
        expect(storiesApi.getReactions).toHaveBeenCalledTimes(1),
      );

      await user.click(screen.getByRole('button', { name: 'Like story' }));
      const before = clear.mock.calls.length;
      unmount();

      // The burst's 2-second timer is cancelled, so it never updates a
      // viewer that is gone.
      expect(clear.mock.calls.length).toBeGreaterThan(before);
      clear.mockRestore();
    });

    it('adds a heart and reads the reactions again', async () => {
      const user = userEvent.setup();
      await show([story('s1')]);
      await waitFor(() =>
        expect(storiesApi.getReactions).toHaveBeenCalledTimes(1),
      );
      vi.mocked(storiesApi.getReactions).mockResolvedValue(
        reactionsOf([{ reaction: '❤️', profileId: 'me' }]),
      );

      await user.click(screen.getByRole('button', { name: 'Like story' }));

      expect(storiesApi.addReaction).toHaveBeenCalledWith('s1', '❤️');
      await waitFor(() =>
        expect(storiesApi.getReactions).toHaveBeenCalledTimes(2),
      );
      await waitFor(() =>
        expect(
          screen
            .getByRole('button', { name: 'Like story' })
            .querySelector('svg'),
        ).toHaveClass('fill-red-500'),
      );
    });

    it('shows the question box to visitors and the poll to everyone', async () => {
      await show([story('s1', { poll: { id: 'p1' }, qnaBox: { id: 'q1' } })]);

      expect(screen.getByTestId('poll')).toHaveTextContent('p1');
      expect(screen.getByTestId('qna')).toHaveTextContent('q1');
    });
  });

  describe('stickers', () => {
    const sticker = (id: string, kind: string, settings = {}) => ({
      id,
      kind,
      settings,
      x: 0.1,
      y: -0.2,
      scale: 1,
      rotation: 0,
    });

    it('shows each poll and question of a story where it was placed, through the routes of stickers', async () => {
      await show([
        story('s1', {
          stickers: [
            sticker('st-1', 'POLL'),
            sticker('st-2', 'QUESTION', { prompt: 'Ask me' }),
            sticker('st-3', 'POLL'),
          ],
          // What older servers sent; not used when stickers are there.
          poll: { id: 'st-1' },
        } as Partial<Story>),
      ]);

      expect(screen.getAllByTestId('poll').map((n) => n.textContent)).toEqual([
        'sticker:st-1',
        'sticker:st-3',
      ]);
      expect(screen.getByTestId('qna')).toHaveTextContent(
        'sticker:st-2:Ask me',
      );
      expect(screen.getAllByTestId('placed-sticker')).toHaveLength(3);
    });

    it('hides a question sticker from the author of the story', async () => {
      await show([
        story('s1', {
          profileId: 'me',
          stickers: [sticker('st-2', 'QUESTION', { prompt: 'Ask me' })],
        } as Partial<Story>),
      ]);

      expect(screen.queryByTestId('qna')).not.toBeInTheDocument();
    });

    it('shows a post shared to the story as a card that opens it, or says it is gone', async () => {
      await show([
        story('s1', {
          stickers: [
            sticker('st-p', 'POST', {
              postId: 'f-1',
              post: {
                id: 'f-1',
                type: 'FRAME',
                image: 'https://media.example/f.jpg',
                username: 'ana',
                avatar: null,
              },
            }),
            sticker('st-g', 'POST', { postId: 'gone', post: null }),
          ],
        } as Partial<Story>),
      ]);

      expect(screen.getByLabelText('Open the post of ana')).toHaveAttribute(
        'href',
        '/frames?post=f-1',
      );
      expect(
        screen.getByText('This post is not available'),
      ).toBeInTheDocument();
      expect(screen.getAllByTestId('placed-sticker')).toHaveLength(2);
    });

    it('opens a mention and a place, and leaves out one the server could not name', async () => {
      await show([
        story('s1', {
          stickers: [
            sticker('st-m', 'MENTION', { profileId: 'p-ana', username: 'ana' }),
            sticker('st-l', 'LOCATION', { placeId: 'pl-1', name: 'Madrid' }),
            sticker('st-x', 'MENTION', { profileId: 'p-gone' }),
            sticker('st-y', 'LOCATION', { placeId: 'pl-2' }),
          ],
        } as Partial<Story>),
      ]);

      // Found by label: a placed sticker is hidden until it is measured,
      // and the test page has no layout.
      expect(screen.getByLabelText("Open @ana's profile")).toHaveAttribute(
        'href',
        '/ana',
      );
      expect(screen.getByLabelText('See Madrid on the map')).toHaveAttribute(
        'href',
        '/explore/map?place=pl-1',
      );
      expect(screen.getAllByTestId('placed-sticker')).toHaveLength(2);
    });

    it('says where a link leads before opening it, and leaves out a link the server sent empty', async () => {
      await show([
        story('s1', {
          stickers: [
            sticker('st-l', 'LINK', {
              url: 'https://shop.example/x',
              domain: 'shop.example',
            }),
            sticker('st-x', 'LINK', { domain: 'gone.example' }),
          ],
        } as Partial<Story>),
      ]);

      expect(
        screen.queryByLabelText('Open the link to gone.example'),
      ).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Open the link to shop.example'));

      expect(
        screen.getByRole('dialog', { name: 'You are leaving CircleSfera' }),
      ).toHaveTextContent('shop.example');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('shows the song of the story, which turns its sound on and off', async () => {
      await show([
        story('s1', {
          stickers: [
            sticker('st-m', 'MUSIC', { title: 'Luz', artist: 'Ana' }),
            sticker('st-x', 'MUSIC', {}),
          ],
        } as Partial<Story>),
      ]);

      fireEvent.click(screen.getByLabelText('Mute the sound: Luz, Ana'));
      fireEvent.click(screen.getByLabelText('Play the sound: Luz, Ana'));
      expect(
        screen.getByLabelText('Mute the sound: Luz, Ana'),
      ).toBeInTheDocument();
      expect(screen.getAllByTestId('placed-sticker')).toHaveLength(1);
    });

    it('keeps the story going when its song is turned on or off', async () => {
      vi.useFakeTimers();
      await show([
        story('s1', {
          stickers: [sticker('st-m', 'MUSIC', { title: 'Luz', artist: 'Ana' })],
        } as Partial<Story>),
        story('s2'),
      ]);
      const song = screen.getByLabelText('Mute the sound: Luz, Ana');

      fireEvent.pointerDown(song);
      fireEvent.pointerUp(song);
      fireEvent.click(song);
      act(() => {
        vi.advanceTimersByTime(8000);
      });
      await settle();

      expect(position()).toMatch(/^Story 2 of 2/);
    });

    it('waits while the tab is left behind by another one', async () => {
      vi.useFakeTimers();
      await show([story('s1'), story('s2')]);
      act(() =>
        useTabLeftBehind.setState({
          now: { signedIn: true, username: 'dos', before: 'uno' },
        }),
      );
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      await settle();
      expect(position()).toMatch(/^Story 1 of 2/);

      act(() => useTabLeftBehind.setState({ now: null }));
      act(() => {
        vi.advanceTimersByTime(8000);
      });
      await settle();
      expect(position()).toMatch(/^Story 2 of 2/);
    });

    it('shows a countdown where it was placed, for a viewer to be reminded', async () => {
      await show([
        story('s1', {
          stickers: [
            sticker('st-c', 'COUNTDOWN', { title: 'Fiesta', endsAt: '' }),
          ],
        } as Partial<Story>),
      ]);

      expect(screen.getByTestId('countdown')).toHaveTextContent('st-c:viewer');
    });

    const mentionsMe = (over: Partial<Story> = {}) =>
      story('s1', {
        standardUrl: 'https://media.test/s1-1080.jpg',
        stickers: [
          sticker('st-m', 'MENTION', { profileId: 'me', username: 'yo' }),
        ],
        ...over,
      } as Partial<Story>);

    it('lets the person mentioned add it to their story, with its picture and a mention of its author', async () => {
      await show([mentionsMe()]);

      fireEvent.click(
        screen.getByRole('button', { name: 'Add to your story' }),
      );

      expect(navigate).toHaveBeenCalledWith('/create?mode=story', {
        state: {
          storyStart: {
            backgroundUrl: 'https://media.test/s1-1080.jpg',
            elements: [
              expect.objectContaining({
                type: 'mention',
                content: JSON.stringify({
                  profileId: 'author',
                  username: 'ana',
                }),
              }),
            ],
          },
        },
      });
    });

    it('starts from the cover of a video story', async () => {
      await show([
        mentionsMe({
          mediaType: 'video',
          thumbnailUrl: 'https://media.test/s1-cover.jpg',
        }),
      ]);

      fireEvent.click(
        screen.getByRole('button', { name: 'Add to your story' }),
      );

      expect(navigate.mock.calls[0][1].state.storyStart.backgroundUrl).toBe(
        'https://media.test/s1-cover.jpg',
      );
    });

    it('offers it to nobody else, and not for a story for close friends or a paid one', async () => {
      const offered = async (s: Story) => {
        const view = await show([s]);
        const found = screen.queryByRole('button', {
          name: 'Add to your story',
        });
        view.unmount();
        return found !== null;
      };

      expect(
        await offered(
          story('s1', {
            stickers: [
              sticker('st-m', 'MENTION', {
                profileId: 'p-eva',
                username: 'eva',
              }),
            ],
          } as Partial<Story>),
        ),
      ).toBe(false);
      expect(await offered(mentionsMe({ isCloseFriendsOnly: true }))).toBe(
        false,
      );
      expect(await offered(mentionsMe())).toBe(true);
    });
  });

  describe('the ads between stories', () => {
    const people = ['ana', 'bea', 'carla', 'dani'].map((name) =>
      story(name, {
        profileId: name,
        profile: { id: name, username: name } as Story['profile'],
      }),
    );
    const adPost = (media: object = { type: 'image', url: 'ad.jpg' }) =>
      ({
        id: 'ad-post',
        profileId: 'shop',
        profile: { id: 'shop', username: 'acme' },
        caption: 'Breakfast by the sea',
        createdAt: new Date().toISOString(),
        media: [{ id: 'm', order: 0, ...media }],
        isPromoted: true,
        ad: {
          id: 'ad-1',
          placement: 'STORIES',
          objective: 'LINK_CLICKS',
          advertiser: 'Acme SL',
          payer: null,
          destinationUrl: 'https://acme.test/menu',
          reasons: { country: null, interests: [], context: false },
        },
      }) as unknown as Post;
    let ask: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      ask = vi
        .spyOn(feedApi, 'getBetweenStories')
        .mockResolvedValue([adPost()]);
      player.play.mockImplementation(() => Promise.resolve());
    });
    const isAd = () => screen.queryByText('Breakfast by the sea') !== null;

    it('plays one after the stories of three people, then goes on', async () => {
      await show(people, 0, true);
      // With the stories being watched, those that play first before.
      expect(ask).toHaveBeenCalledWith(1, ['ana', 'bea', 'carla', 'dani']);
      for (let at = 0; at < 3; at += 1) {
        expect(isAd()).toBe(false);
        tapAt(250);
        await settle();
      }

      expect(isAd()).toBe(true);
      expect(
        screen.getAllByText('Ad from Acme SL').length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        screen.getByRole('link', { name: 'Visit website' }),
      ).toHaveAttribute('href', 'https://acme.test/menu');
      // It is no story: nothing of one is asked or told of it.
      expect(storiesApi.markViewed).toHaveBeenCalledTimes(3);
      expect(storiesApi.getReactions).toHaveBeenCalledTimes(3);
      expect(screen.queryAllByRole('button', { name: 'Like' })).toHaveLength(0);

      tapAt(250);
      await settle();
      expect(position()).toBe('Story 1 of 1 from dani');
    });

    it('asks for none where there is no room for one, nor out of the feed', async () => {
      await show(people.slice(0, 3), 0, true);
      await show(people, 0);
      expect(ask).not.toHaveBeenCalled();
    });

    it('plays the stories all the same when they do not come', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      ask.mockRejectedValue(new Error('offline'));
      await show(people, 0, true);
      expect(ask).toHaveBeenCalledTimes(1);
      for (let at = 0; at < 3; at += 1) {
        tapAt(250);
        await settle();
      }
      expect(position()).toBe('Story 1 of 1 from dani');
    });

    const openAd = async () => {
      await show(people, 0, true);
      for (let at = 0; at < 3; at += 1) {
        tapAt(250);
        await settle();
      }
    };

    it('tells it was opened as its link is pressed', async () => {
      const opened = vi
        .spyOn(placementsApi, 'opened')
        .mockResolvedValue({} as never);
      await openAd();
      fireEvent.click(screen.getByRole('link', { name: 'Visit website' }));
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened).toHaveBeenCalledWith('ad-1', 'STORIES');
    });

    it('is told as seen once it has been on screen for a second', async () => {
      vi.useFakeTimers();
      const watched = new Map<Element, IntersectionObserverCallback>();
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          private readonly callback: IntersectionObserverCallback;
          constructor(callback: IntersectionObserverCallback) {
            this.callback = callback;
          }
          observe = (element: Element) => watched.set(element, this.callback);
          disconnect = vi.fn();
        },
      );
      const seen = vi
        .spyOn(placementsApi, 'seen')
        .mockResolvedValue({} as never);
      await openAd();
      const frames = screen.getAllByTestId('story-frame');
      const [callback] = frames.flatMap((frame) => watched.get(frame) ?? []);
      callback(
        [{ intersectionRatio: 1 } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      act(() => void vi.advanceTimersByTime(900));
      expect(seen).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(200));
      expect(seen.mock.calls).toEqual([['ad-1', 'STORIES']]);
      vi.unstubAllGlobals();
    });

    it('one that comes late does not go before what already plays', async () => {
      let come: (ads: Post[]) => void = () => undefined;
      ask.mockReturnValue(
        new Promise((resolve) => {
          come = resolve;
        }),
      );
      await openAd();
      expect(position()).toBe('Story 1 of 1 from dani');
      await act(async () => come([adPost()]));
      expect(isAd()).toBe(false);
      expect(position()).toBe('Story 1 of 1 from dani');
    });

    it('goes on once its advertiser is hidden', async () => {
      const hide = vi
        .spyOn(placementsApi, 'hide')
        .mockResolvedValue({} as never);
      await openAd();
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      fireEvent.click(screen.getByRole('button', { name: /Hide ads from/ }));
      await settle();
      expect(hide).toHaveBeenCalledWith('shop');
      expect(position()).toBe('Story 1 of 1 from dani');

      // Nor is it met again going back, or forth after it.
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      await settle();
      expect(position()).toMatch(/^Story/);
      expect(position()).not.toContain('dani');
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      await settle();
      expect(position()).toBe('Story 1 of 1 from dani');
    });

    it('waits while why it is shown is being read', async () => {
      vi.useFakeTimers();
      await openAd();
      fireEvent.click(screen.getByRole('button', { name: /^Ad\./ }));
      expect(screen.getByText('Why am I seeing this ad?')).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(20_000));
      await settle();
      // The story of the next person would say which one it is.
      expect(screen.queryByText(/^Story \d+ of/)).not.toBeInTheDocument();
      expect(isAd()).toBe(true);
    });

    const openRefusedVideo = async () => {
      ask.mockResolvedValue([adPost({ type: 'video', url: 'ad.mp4' })]);
      const refused = Object.assign(new Error('no'), {
        name: 'NotAllowedError',
      });
      player.play.mockRejectedValueOnce(refused);
      await openAd();
    };
    // The one of what plays now: what it follows is still leaving.
    const sound = () =>
      screen
        .getAllByRole('button', { name: /^(Mute|Unmute)$/ })
        .at(-1) as Element;

    it('starts its video without sound where the phone asks for it, and gives it back after', async () => {
      await openRefusedVideo();
      expect(player.play).toHaveBeenCalledTimes(2);
      expect(sound()).toHaveAccessibleName('Unmute');
      tapAt(250);
      await settle();
      expect(position()).toBe('Story 1 of 1 from dani');
      expect(sound()).toHaveAccessibleName('Mute');
    });

    it('leaves the sound off for whoever had none, though the phone plays nothing', async () => {
      const refused = Object.assign(new Error('no'), {
        name: 'NotAllowedError',
      });
      ask.mockResolvedValue([adPost({ type: 'video', url: 'ad.mp4' })]);
      await show(people, 0, true);
      fireEvent.click(sound());
      player.play.mockRejectedValue(refused);
      for (let at = 0; at < 4; at += 1) {
        tapAt(250);
        await settle();
      }
      expect(position()).toBe('Story 1 of 1 from dani');
      expect(sound()).toHaveAccessibleName('Unmute');
    });

    it('leaves the sound off after it for whoever turned it off', async () => {
      await openRefusedVideo();
      fireEvent.click(sound());
      expect(sound()).toHaveAccessibleName('Mute');
      fireEvent.click(sound());
      tapAt(250);
      await settle();
      expect(position()).toBe('Story 1 of 1 from dani');
      expect(sound()).toHaveAccessibleName('Unmute');
    });
  });

  describe('a promoted story between those of others', () => {
    const people = [...'abcdefg'].map((name) =>
      story(name, {
        profileId: name,
        profile: { id: name, username: name } as Story['profile'],
      }),
    );
    const promoted = (id: string, over: Partial<Story> = {}) =>
      ({
        ...story(id, {
          profileId: 'shop',
          profile: { id: 'shop', username: 'acme' } as Story['profile'],
        }),
        isStory: true,
        isPromoted: true,
        promotionId: `promo-${id}`,
        promotionCountries: ['ES', 'PT'],
        promotionLanguages: ['en'],
        ...over,
      }) as PromotedStory;
    const link = {
      id: 'st-l',
      kind: 'LINK',
      settings: { url: 'https://shop.example/x', domain: 'shop.example' },
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
    };

    // The browser says what is on screen, of the element last watched.
    const watched = new Map<Element, IntersectionObserverCallback>();
    const threshold = vi.fn();
    let ask: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      watched.clear();
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          private readonly callback: IntersectionObserverCallback;
          constructor(
            callback: IntersectionObserverCallback,
            options: IntersectionObserverInit,
          ) {
            this.callback = callback;
            threshold(options.threshold);
          }
          observe = (element: Element) => watched.set(element, this.callback);
          disconnect = vi.fn();
        },
      );
      for (const tell of [
        creatorApi.recordPromotionView,
        creatorApi.recordPromotionClick,
      ]) {
        vi.mocked(tell).mockResolvedValue({} as never);
      }
      ask = vi
        .spyOn(feedApi, 'getBetweenStories')
        .mockResolvedValue([promoted('p1')]);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const steps = async (count: number, x = 250) => {
      for (let at = 0; at < count; at += 1) {
        tapAt(x);
        await settle();
      }
    };
    const openPromoted = async () => {
      const shown = await show(people, 0, true);
      await steps(3);
      return shown;
    };
    const isOnScreen = (
      isIntersecting: boolean,
      intersectionRatio = isIntersecting ? 1 : 0,
    ) => {
      const frame = screen.getAllByTestId('story-frame').at(-1) as Element;
      act(() =>
        watched.get(frame)?.(
          [{ isIntersecting, intersectionRatio } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        ),
      );
    };
    const last = (all: HTMLElement[]) => all.at(-1) as HTMLElement;
    const openMenu = () =>
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    it('plays after three people as a story of its author, labelled as promoted', async () => {
      await openPromoted();

      expect(position()).toBe('Story 1 of 1 from acme. Promoted');
      expect(screen.getByText('Promoted')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'acme' })).toHaveAttribute(
        'href',
        '/acme',
      );
      // It is seen, liked and answered as any other.
      expect(storiesApi.markViewed).toHaveBeenLastCalledWith('p1');
      expect(storiesApi.getReactions).toHaveBeenLastCalledWith('p1');
      fireEvent.click(last(screen.getAllByRole('button', { name: /^Like/ })));
      await settle();
      expect(storiesApi.addReaction).toHaveBeenCalledWith('p1', '❤️');
      fireEvent.change(last(screen.getAllByPlaceholderText('Reply...')), {
        target: { value: 'How much is it?' },
      });
      fireEvent.click(
        last(screen.getAllByRole('button', { name: 'Send reply' })),
      );
      await settle();
      expect(chatApi.sendMessage).toHaveBeenCalledWith({
        recipientId: 'shop',
        content: 'How much is it?',
        storyId: 'p1',
      });

      await steps(1);
      expect(position()).toBe('Story 1 of 1 from d');
    });

    it('is told as shown once it is on screen, by the measure of a promoted post, and never again', async () => {
      ask.mockResolvedValue([
        promoted('p1'),
        promoted('p2', { profileId: 'other' }),
      ]);
      const told = vi.mocked(creatorApi.recordPromotionView).mock;
      await openPromoted();
      expect(threshold).toHaveBeenLastCalledWith(0.3);
      isOnScreen(false);
      // Said to be on screen for less than what was asked for.
      isOnScreen(true, 0.1);
      expect(told.calls).toEqual([]);
      isOnScreen(true, 0.2999);
      expect(told.calls).toEqual([['promo-p1']]);

      // On to the other one, and back past it.
      await steps(4);
      isOnScreen(true);
      expect(told.calls).toEqual([['promo-p1'], ['promo-p2']]);
      await steps(4, 10);
      expect(position()).toBe('Story 1 of 1 from acme. Promoted');
      isOnScreen(true);
      expect(told.calls).toEqual([['promo-p1'], ['promo-p2']]);
    });

    it('is told as opened once, by its author or by a link that is really opened', async () => {
      const leave = vi.spyOn(window, 'open').mockReturnValue(null);
      ask.mockResolvedValue([
        promoted('p1', { stickers: [link] as unknown as Story['stickers'] }),
      ]);
      const told = vi.mocked(creatorApi.recordPromotionClick).mock;
      await openPromoted();

      const openLink = () =>
        fireEvent.click(screen.getByLabelText('Open the link to shop.example'));
      openLink();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(told.calls).toEqual([]);
      openLink();
      fireEvent.click(screen.getByRole('button', { name: 'Open link' }));
      expect(leave).toHaveBeenCalledTimes(1);
      expect(told.calls).toEqual([['promo-p1']]);

      fireEvent.click(screen.getByRole('link', { name: 'acme' }));
      expect(told.calls).toEqual([['promo-p1']]);
    });

    it('is told as opened as its author is', async () => {
      await openPromoted();
      expect(creatorApi.recordPromotionClick).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('link', { name: 'acme' }));
      expect(creatorApi.recordPromotionClick).toHaveBeenCalledWith('promo-p1');
    });

    it('says why it is shown, of a story, and waits meanwhile', async () => {
      vi.useFakeTimers();
      await openPromoted();
      openMenu();
      act(() => void vi.advanceTimersByTime(20_000));
      fireEvent.click(
        screen.getByRole('button', { name: 'Why am I seeing this?' }),
      );

      expect(
        screen.getByText('@acme paid to promote this story.'),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'It is shown to people in Spain and Portugal. Only people who use the app in English see it.',
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/^Promoted stories are not aimed by your interests/),
      ).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(20_000));
      await settle();
      expect(position()).toBe('Story 1 of 1 from acme. Promoted');
    });

    it('opens why it is shown from its label too', async () => {
      await openPromoted();
      fireEvent.click(
        screen.getByRole('button', { name: 'Promoted. Why am I seeing this?' }),
      );
      expect(
        screen.getByText('@acme paid to promote this story.'),
      ).toBeInTheDocument();
    });

    it('goes on once its advertiser is hidden, and passes over all it pays for', async () => {
      const hide = vi
        .spyOn(placementsApi, 'hide')
        .mockResolvedValue({} as never);
      ask.mockResolvedValue([promoted('p1'), promoted('p2')]);
      await openPromoted();
      openMenu();
      fireEvent.click(
        screen.getByRole('button', { name: 'Hide ads from acme' }),
      );
      await settle();
      expect(hide).toHaveBeenCalledWith('shop');
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringContaining('promoted stories'),
      );
      expect(position()).toBe('Story 1 of 1 from d');

      await steps(1, 10);
      expect(position()).toBe('Story 1 of 1 from c');
      await steps(1);
      expect(position()).toBe('Story 1 of 1 from d');
      // The other one it pays for is next to the last person.
      await steps(3);
      expect(position()).toBe('Story 1 of 1 from g');
    });

    it('is reported as the story it is', async () => {
      vi.mocked(reportsApi.create).mockResolvedValue({} as never);
      await openPromoted();
      openMenu();
      fireEvent.click(screen.getByRole('button', { name: 'Report' }));
      fireEvent.click(screen.getByRole('button', { name: "It's spam" }));
      fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
      await settle();
      expect(reportsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ targetType: 'STORY', targetId: 'p1' }),
      );
    });
  });

  describe('my own story', () => {
    const mine = (over: Partial<Story> = {}) =>
      story('s1', { profileId: 'me', ...over });

    it('does not count my own view and shows who reacted', async () => {
      vi.mocked(storiesApi.getReactions).mockResolvedValue(
        reactionsOf([
          { reaction: '🔥', profileId: 'p2', profile: { username: 'luis' } },
        ]),
      );
      await show([mine({ _count: { views: 7 } } as Partial<Story>)]);

      expect(await screen.findByText('luis')).toBeInTheDocument();
      expect(screen.getByText(/7\s+Views/)).toBeInTheDocument();
      expect(storiesApi.markViewed).not.toHaveBeenCalled();
      expect(screen.queryByPlaceholderText('Reply...')).not.toBeInTheDocument();
    });

    it('hides its question sticker from its author, who reads the responses instead', async () => {
      await show([
        mine({
          stickers: [
            {
              id: 'st-2',
              kind: 'QUESTION',
              settings: { prompt: 'Ask me' },
              x: 0,
              y: 0,
              scale: 1,
              rotation: 0,
            },
          ],
        } as Partial<Story>),
      ]);

      expect(screen.queryByTestId('qna')).not.toBeInTheDocument();
      expect(screen.getByText('Responses')).toBeInTheDocument();
    });

    it('lists who saw it', async () => {
      const user = userEvent.setup();
      vi.mocked(storiesApi.getViews).mockResolvedValue({
        data: {
          data: [{ id: 'v1', profile: { id: 'v1', username: 'marta' } }],
        },
      } as never);
      await show([mine()]);

      await user.click(screen.getByRole('button', { name: /Views/ }));

      expect(storiesApi.getViews).toHaveBeenCalledWith('s1');
      expect(apiClient.get).not.toHaveBeenCalled();
      expect(await screen.findByText('marta')).toBeInTheDocument();
    });

    it('shows the responses of its poll and question, and not of a hashtag', async () => {
      const user = userEvent.setup();
      vi.mocked(storiesApi.getViews).mockResolvedValue({
        data: { data: [] },
      } as never);
      const marta = {
        id: 'u1',
        username: 'marta',
        fullName: null,
        avatar: null,
      };
      vi.mocked(apiClient.get).mockImplementation(async (url: string) => ({
        data:
          url === 'stories/stickers/st-1'
            ? {
                id: 'st-1',
                kind: 'POLL',
                settings: { question: '¿Playa?', options: ['Sí', 'No'] },
                totalResponses: 1,
                myResponse: null,
                options: [
                  { index: 0, text: 'Sí', votes: 1, percentage: 100 },
                  { index: 1, text: 'No', votes: 0, percentage: 0 },
                ],
                responders: [
                  {
                    optionIndex: 0,
                    value: null,
                    createdAt: '',
                    profile: marta,
                  },
                ],
              }
            : {
                id: 'st-2',
                kind: 'QUESTION',
                settings: { prompt: 'Ask me' },
                totalResponses: 1,
                answers: [
                  { id: 'a1', text: 'Why?', createdAt: '', profile: marta },
                ],
              },
      }));
      const at = { x: 0, y: 0, scale: 1, rotation: 0 };
      await show([
        mine({
          stickers: [
            { id: 'st-1', kind: 'POLL', settings: {}, ...at },
            { id: 'st-2', kind: 'QUESTION', settings: {}, ...at },
            { id: 'st-3', kind: 'HASHTAG', settings: { tag: 'a' }, ...at },
          ],
        } as Partial<Story>),
      ]);

      await user.click(screen.getByRole('button', { name: /Views/ }));

      expect(await screen.findByText('Why?')).toBeInTheDocument();
      expect(screen.getByText('¿Playa?')).toBeInTheDocument();
      expect(screen.getByText('1 vote · 100 %')).toBeInTheDocument();
      expect(apiClient.get).not.toHaveBeenCalledWith('stories/stickers/st-3');
    });

    it('deletes it after confirming, and closes', async () => {
      const user = userEvent.setup();
      const { onClose, queryClient } = await show([mine()]);
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

      await user.click(
        screen.getByRole('button', { name: 'Delete this story' }),
      );
      await user.click(screen.getByRole('button', { name: 'Delete' }));

      expect(storiesApi.delete).toHaveBeenCalledWith('s1');
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stories'] });
      // Its Profile may be what is under the viewer.
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['userStories'] });
    });

    it('keeps it when the question is cancelled', async () => {
      const user = userEvent.setup();
      const { onClose } = await show([mine()]);

      await user.click(
        screen.getByRole('button', { name: 'Delete this story' }),
      );
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(storiesApi.delete).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('says so when it cannot be deleted, and stays open', async () => {
      const user = userEvent.setup();
      const failure = new Error('nope');
      vi.mocked(storiesApi.delete).mockRejectedValue(failure);
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { onClose } = await show([mine()]);

      await user.click(
        screen.getByRole('button', { name: 'Delete this story' }),
      );
      await user.click(screen.getByRole('button', { name: 'Delete' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('Failed to delete story'),
      );
      expect(log).toHaveBeenCalledWith('Failed to delete story:', failure);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    describe('promoting it', () => {
      const HOUR = 3_600_000;
      const inHours = (hours: number) =>
        new Date(Date.now() + hours * HOUR).toISOString();
      const live = (over: Partial<Story> = {}) =>
        mine({ expiresAt: inHours(10), ...over });
      const promote = () => screen.queryByRole('button', { name: 'Promote' });

      beforeEach(() => {
        me.profile = { id: 'me', accountType: 'CREATOR' };
        me.onTheWeb = true;
        vi.mocked(promotionsApi.getPromotionsOnSale).mockResolvedValue({
          data: { onSale: true },
        } as never);
      });
      afterEach(() => {
        me.profile = { id: 'me' };
        me.onTheWeb = true;
      });

      it('opens the window of that story, which waits meanwhile and goes on after', async () => {
        await show([live(), live({ id: 's2' })]);
        fireEvent.click(await screen.findByRole('button', { name: 'Promote' }));

        const dialog = await screen.findByRole('dialog', {
          name: 'Promote a story',
        });
        expect(promotionsApi.getPromotionAudience).toHaveBeenCalledWith(
          expect.objectContaining({ storyId: 's1', durationDays: 1 }),
        );
        vi.useFakeTimers();
        act(() => {
          vi.advanceTimersByTime(12_000);
        });
        expect(position()).toMatch(/^Story 1 of 2/);

        fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        act(() => {
          vi.advanceTimersByTime(8000);
        });
        await settle();
        expect(position()).toMatch(/^Story 2 of 2/);
      });

      it.each([
        ['it has ended', { expiresAt: inHours(-1) }],
        ['it does not say when it ends', { expiresAt: undefined }],
        ['it is for close friends', { isCloseFriendsOnly: true }],
        ['it is still to be published', { scheduledStatus: 'SCHEDULED' }],
        ['it is of someone else', { profileId: 'author' }],
      ])('is not offered when %s', async (_why, over) => {
        await show([live(over as Partial<Story>)]);
        await waitFor(() =>
          expect(promotionsApi.getPromotionsOnSale).toHaveBeenCalled(),
        );
        await settle();
        expect(promote()).not.toBeInTheDocument();
      });

      it.each([
        ['to a personal profile', { accountType: 'PERSONAL' }],
        ['in the apps', { onTheWeb: false }],
        ['while they are not on sale', { answer: { onSale: false } }],
        // The server refuses the question to a member of a team.
        ['to a member of the team', { refused: true }],
      ])('is not offered %s', async (_who, of) => {
        const { accountType, onTheWeb, answer, refused } = of as {
          accountType?: string;
          onTheWeb?: boolean;
          answer?: { onSale: boolean };
          refused?: boolean;
        };
        if (accountType) me.profile = { id: 'me', accountType };
        if (onTheWeb === false) me.onTheWeb = false;
        const ask = vi.mocked(promotionsApi.getPromotionsOnSale);
        if (answer) ask.mockResolvedValue({ data: answer } as never);
        if (refused) ask.mockRejectedValue({ status: 403 });
        await show([live()]);
        await settle();

        expect(promote()).not.toBeInTheDocument();
        // The rest of what its author does is there all the same.
        expect(
          screen.getByRole('button', { name: 'Delete this story' }),
        ).toBeInTheDocument();
      });
    });
  });

  describe('moving between stories', () => {
    const three = () => [story('s1'), story('s2'), story('s3')];

    it('goes forward on a tap on the right and back on the left edge', async () => {
      await show(three(), 1);
      expect(position()).toBe('Story 2 of 3 from ana');

      tapAt(250);
      await settle();
      expect(position()).toBe('Story 3 of 3 from ana');

      tapAt(20);
      await settle();
      expect(position()).toBe('Story 2 of 3 from ana');
    });

    it('closes after the last one', async () => {
      const { onClose } = await show(three(), 2);

      tapAt(250);

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('stays on the first one on a tap on the left edge', async () => {
      const { onClose } = await show(three(), 0);

      tapAt(20);

      expect(position()).toBe('Story 1 of 3 from ana');
      expect(onClose).not.toHaveBeenCalled();
    });

    it('treats a long press as a pause, not as a tap', async () => {
      vi.useFakeTimers();
      await show(three(), 0);
      const stage = document.querySelector<HTMLElement>(
        '[data-content-shell="playback"] .z-30',
      )!;

      fireEvent.pointerDown(stage, { clientX: 250 });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      fireEvent.pointerUp(stage, { clientX: 250 });

      expect(position()).toBe('Story 1 of 3 from ana');
    });

    it('ignores a swipe', async () => {
      await show(three(), 0);
      const stage = document.querySelector<HTMLElement>(
        '[data-content-shell="playback"] .z-30',
      )!;

      fireEvent.pointerDown(stage, { clientX: 250 });
      fireEvent.pointerUp(stage, { clientX: 120 });

      expect(position()).toBe('Story 1 of 3 from ana');
    });

    it('moves on by itself when the time of a photo runs out', async () => {
      vi.useFakeTimers();
      await show(three(), 0);

      act(() => {
        vi.advanceTimersByTime(5200);
      });
      await settle();

      expect(position()).toBe('Story 2 of 3 from ana');
    });

    it('waits while the delete question is open', async () => {
      vi.useFakeTimers();
      await show([
        story('s1', { profileId: 'me' }),
        story('s2', { profileId: 'me' }),
      ]);

      fireEvent.click(
        screen.getByRole('button', { name: 'Delete this story' }),
      );
      act(() => {
        vi.advanceTimersByTime(8000);
      });

      expect(position()).toBe('Story 1 of 2 from ana');
    });

    it('counts the stories of each person, and goes on to the first one not seen of the next', async () => {
      const bea = {
        profileId: 'bea',
        profile: { id: 'bea', username: 'bea' },
      } as Partial<Story>;
      await show(
        [
          story('a1'),
          story('b1', { ...bea, isViewed: true }),
          story('b2', bea),
          story('b3', bea),
        ],
        0,
      );
      expect(position()).toBe('Story 1 of 1 from ana');
      expect(screen.getByTestId('story-progress').children).toHaveLength(1);

      tapAt(250);
      await settle();
      expect(position()).toBe('Story 2 of 3 from bea');
      const bars = () =>
        Array.from(
          screen.getAllByTestId('story-progress').at(-1)?.children ?? [],
          (bar) => (bar.firstElementChild as HTMLElement).style.width,
        );
      expect(bars()).toEqual(['100%', '0%', '0%']);

      // The one seen is still there, one step back.
      tapAt(20);
      await settle();
      expect(position()).toBe('Story 1 of 3 from bea');
    });

    /** The part of a story a finger comes down on. */
    const touch = () => screen.getAllByTestId('story-touch').at(-1) as Element;

    it.each([
      ['taken away by the browser', 'pointerCancel'],
      ['let go', 'pointerUp'],
    ] as const)(
      'stops while it is pressed, its video too, and goes on once the press is %s',
      async (_what, end) => {
        vi.useFakeTimers();
        await show([
          story('s1', { mediaType: 'video', url: 'https://media.test/s1.mp4' }),
          story('s2'),
        ]);

        fireEvent.pointerDown(touch(), { clientX: 250 });
        for (const ms of [300, 30_000]) {
          act(() => {
            vi.advanceTimersByTime(ms);
          });
        }
        expect(position()).toBe('Story 1 of 2 from ana');
        expect(player.pause).toHaveBeenCalledTimes(1);
        expect(player.play).not.toHaveBeenCalled();

        fireEvent[end](touch(), { clientX: 250 });
        expect(player.play).toHaveBeenCalledTimes(1);
        act(() => {
          vi.advanceTimersByTime(16_000);
        });
        await settle();
        expect(position()).toBe('Story 2 of 2 from ana');
      },
    );

    it('does not start a video that loads while its story is held', async () => {
      vi.useFakeTimers();
      await show([
        story('s1', { mediaType: 'video', url: 'https://media.test/s1.mp4' }),
      ]);
      fireEvent.pointerDown(touch(), { clientX: 250 });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      player.pause.mockClear();

      act(() => player.starts());
      expect(player.pause).toHaveBeenCalledTimes(1);
      fireEvent.pointerUp(touch(), { clientX: 250 });
      expect(player.play).toHaveBeenCalledTimes(1);
      // Its own play, now that nothing holds it.
      act(() => player.starts());
      expect(player.pause).toHaveBeenCalledTimes(1);
    });

    it('goes on after a sticker is touched, in this story and in the next', async () => {
      vi.useFakeTimers();
      const poll = {
        id: 'st-1',
        kind: 'POLL',
        settings: {},
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
      };
      await show([
        story('s1', { stickers: [poll] } as Partial<Story>),
        story('s2'),
      ]);
      fireEvent.pointerDown(screen.getByTestId('poll'));
      fireEvent.pointerUp(screen.getByTestId('poll'));
      act(() => {
        vi.advanceTimersByTime(5200);
      });
      await settle();
      expect(position()).toBe('Story 2 of 2 from ana');
    });

    it('waits while a reply is written, spaces and all, and goes on after it', async () => {
      vi.useFakeTimers();
      await show([story('s1'), story('s2')]);
      const reply = screen.getByPlaceholderText('Reply...');
      act(() => reply.focus());
      fireEvent.keyDown(reply, { key: ' ' });
      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(position()).toBe('Story 1 of 2 from ana');

      act(() => reply.blur());
      act(() => {
        vi.advanceTimersByTime(5200);
      });
      await settle();
      expect(position()).toBe('Story 2 of 2 from ana');
    });

    it('says a reply was sent for a moment, and leaves nothing running once closed', async () => {
      vi.useFakeTimers();
      const send = async () => {
        const reply = screen.getByPlaceholderText('Reply...');
        fireEvent.change(reply, { target: { value: 'Nice' } });
        fireEvent.submit(reply);
        await settle();
      };
      const sent = () => screen.queryByPlaceholderText('Sent!');
      // What still runs once the viewer is closed.
      const leftBy = async (before: () => Promise<void>) => {
        await show([story('s1'), story('s2')]);
        await before();
        cleanup();
        const left = vi.getTimerCount();
        vi.clearAllTimers();
        return left;
      };

      const untouched = await leftBy(async () => undefined);
      expect(await leftBy(send)).toBe(untouched);

      await show([story('s1'), story('s2')]);
      await send();
      expect(sent()).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(sent()).toBeNull();
    });

    it('goes on once a reply is sent with the keyboard', async () => {
      vi.useFakeTimers();
      await show([story('s1'), story('s2')]);
      const reply = screen.getByPlaceholderText('Reply...');
      act(() => reply.focus());
      fireEvent.change(reply, { target: { value: 'Hello' } });
      fireEvent.submit(reply);
      await settle();
      expect(reply).not.toHaveFocus();

      act(() => {
        vi.advanceTimersByTime(5200);
      });
      await settle();
      expect(position()).toBe('Story 2 of 2 from ana');
    });

    it('leaves alone another field the person went on to while the reply was sent', async () => {
      await show([story('s1'), story('s2')]);
      const reply = screen.getByPlaceholderText('Reply...');
      const other = document.body.appendChild(document.createElement('input'));
      fireEvent.change(reply, { target: { value: 'Hello' } });
      fireEvent.submit(reply);
      act(() => other.focus());
      await waitFor(() => expect(reply).toHaveValue(''));
      expect(other).toHaveFocus();
      other.remove();
    });

    it('goes on when the field written in goes away, as the one of an answered question', async () => {
      vi.useFakeTimers();
      await show([story('s1'), story('s2')]);
      const reply = screen.getByPlaceholderText('Reply...');
      act(() => reply.focus());
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(position()).toBe('Story 1 of 2 from ana');
      // Taken off without a word of its focus, as React does.
      vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
      for (const ms of [400, 5200]) {
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      }
      await settle();
      expect(position()).toBe('Story 2 of 2 from ana');
    });

    it('never opens the menu of a long press over a story, only the one of its field', async () => {
      await show([story('s1')]);
      // What `fireEvent` gives: whether the browser does what it does.
      expect(fireEvent.contextMenu(touch())).toBe(false);
      expect(
        fireEvent.contextMenu(screen.getByPlaceholderText('Reply...')),
      ).toBe(true);
      expect(screen.getByAltText('Story')).toHaveClass('pointer-events-none');
    });

    it('marks each story as seen when it comes up', async () => {
      await show(three(), 0);
      await waitFor(() =>
        expect(storiesApi.markViewed).toHaveBeenCalledWith('s1'),
      );

      tapAt(250);

      await waitFor(() =>
        expect(storiesApi.markViewed).toHaveBeenCalledWith('s2'),
      );
    });
  });

  it('shows what was painted over a video story until the server joins them', async () => {
    await show([
      story('s1', {
        mediaType: 'video',
        url: 'https://media.test/s1.mp4',
        overlayUrl: 'https://media.test/s1-layer.avif',
      }),
    ]);

    const frame = screen.getByTestId('story-frame');
    expect(frame.querySelector('[data-testid="story-video"]')).toHaveAttribute(
      'data-src',
      'https://media.test/s1.mp4',
    );
    expect(screen.getByTestId('story-layer')).toHaveAttribute(
      'src',
      'https://media.test/s1-layer.avif',
    );
  });

  it('plays a video story in the player', async () => {
    await show([
      story('s1', { mediaType: 'video', url: 'https://media.test/s1.mp4' }),
    ]);

    const players = screen.getAllByTestId('story-video');
    expect(players.at(-1)).toHaveAttribute(
      'data-src',
      'https://media.test/s1.mp4',
    );
    // Joined, or never painted: the video alone.
    expect(screen.queryByTestId('story-layer')).not.toBeInTheDocument();
  });

  it('switches the sound and closes from the header', async () => {
    const user = userEvent.setup();
    const { onClose } = await show([story('s1')]);

    await user.click(screen.getByRole('button', { name: 'Mute' }));
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Close story viewer' }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes at once when there is nothing to show', async () => {
    const { onClose } = await show([]);

    expect(onClose).toHaveBeenCalled();
    expect(
      document.querySelector('[data-content-shell="playback"]'),
    ).toBeNull();
  });

  it('stands on the flat base colour, with no wash of the brand colours over its backdrop', async () => {
    await show([story('s1')]);

    const shell = document.querySelector<HTMLElement>(
      '[data-content-shell="playback"]',
    );
    expect(shell).toHaveClass('bg-surface-base');
    expect(
      shell?.querySelector('[class*="from-brand-"], [class*="to-brand-"]'),
    ).toBeNull();
  });
});
