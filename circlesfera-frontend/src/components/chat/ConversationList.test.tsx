import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatApi } from '../../services/chat.service';
import { useAuthStore } from '../../stores/authStore';
import { useNotificationsStore } from '../../stores/notificationsStore';
import { renderWithProviders } from '../../test/test-utils';
import ConversationList from './ConversationList';

vi.mock('../../services/chat.service', () => ({
  chatApi: { getConversationPage: vi.fn() },
}));
vi.mock('./NewChatModal', () => ({ default: () => null }));
vi.mock('../UserAvatar', () => ({ default: () => null }));
// Render every row: jsdom has no layout for the virtualizer to measure.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 72,
        key: index,
      })),
    getTotalSize: () => count * 72,
    measureElement: () => {},
  }),
}));

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();
const socket = {
  on: (event: string, fn: Handler) => handlers.set(event, fn),
  off: (event: string) => handlers.delete(event),
};
vi.mock('../../stores/socketStore', () => ({
  useSocketStore: () => ({ socket, userStatuses: {} }),
}));

const conv = (id: string, username: string, text: string) => ({
  id,
  name: null,
  isGroup: false,
  participants: [
    { profileId: 'me', profile: { id: 'me', username: 'me' } },
    { profileId: `p-${id}`, profile: { id: `p-${id}`, username } },
  ],
  messages: [
    {
      id: `m-${id}`,
      conversationId: id,
      content: text,
      senderId: `p-${id}`,
      createdAt: '2026-10-01T10:00:00.000Z',
    },
  ],
  updatedAt: '2026-10-01T10:00:00.000Z',
});

describe('ConversationList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    useAuthStore.setState({ profile: { id: 'me', username: 'me' } as never });
    useNotificationsStore.setState({ unreadMessagesCount: 2 });
    vi.mocked(chatApi.getConversationPage).mockImplementation(((
      folder: string,
    ) =>
      Promise.resolve({
        data: {
          items:
            folder === 'requests'
              ? [conv('c9', 'stranger', 'hola')]
              : folder === 'hidden_requests'
                ? [conv('c7', 'troll', 'algo feo')]
                : [conv('c1', 'ana', 'first'), conv('c2', 'leo', 'second')],
          nextCursor: null,
        },
      })) as never);
  });

  const order = () =>
    screen
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'))
      .filter((h) => h?.startsWith('/direct/inbox/t/'));

  it('lists the inbox with the unread and request counts, in the app language', async () => {
    const { i18n } = renderWithProviders(<ConversationList />, { lng: 'en' });

    expect(await screen.findByText('ana')).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('chat.inbox'))).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('chat.requests'))).toBeInTheDocument();
    expect(screen.queryByText('Bandeja')).not.toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('shows message requests in their own folder', async () => {
    const { i18n } = renderWithProviders(<ConversationList />);
    await screen.findByText('ana');

    fireEvent.click(screen.getByText(i18n!.t('chat.requests')));

    expect(await screen.findByText('stranger')).toBeInTheDocument();
    expect(screen.queryByText('ana')).not.toBeInTheDocument();
  });

  it('keeps the requests with a hidden word in their own list, reached from the requests', async () => {
    const { i18n } = renderWithProviders(<ConversationList />, { lng: 'en' });
    await screen.findByText('ana');
    expect(chatApi.getConversationPage).not.toHaveBeenCalledWith(
      'hidden_requests',
      null,
    );

    fireEvent.click(screen.getByText(i18n!.t('chat.requests')));
    await screen.findByText('stranger');
    expect(screen.queryByText('troll')).not.toBeInTheDocument();

    fireEvent.click(
      await screen.findByRole('button', { name: /Hidden requests\s*1/ }),
    );
    expect(await screen.findByText('troll')).toBeInTheDocument();
    expect(screen.queryByText('stranger')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hidden requests' }));
    expect(await screen.findByText('stranger')).toBeInTheDocument();
  });

  it('says there are no requests in the app language', async () => {
    vi.mocked(chatApi.getConversationPage).mockResolvedValue({
      data: { items: [], nextCursor: null },
    } as never);
    const { i18n } = renderWithProviders(<ConversationList />, { lng: 'en' });
    await screen.findByText(i18n!.t('chat.no_messages'));

    fireEvent.click(screen.getByText(i18n!.t('chat.requests')));

    expect(
      await screen.findByText(i18n!.t('chat.no_requests')),
    ).toBeInTheDocument();
  });

  it('shows someone in a block with the viewer as an unavailable user, with no handle or picture', async () => {
    const blocked = conv('c3', 'bob', 'old message');
    blocked.participants[1].profile = {
      id: 'p-c3',
      username: null,
      unavailable: true,
    } as never;
    vi.mocked(chatApi.getConversationPage).mockResolvedValue({
      data: { items: [blocked], nextCursor: null },
    } as never);
    const { i18n } = renderWithProviders(<ConversationList />, { lng: 'en' });

    expect(
      await screen.findByText(i18n!.t('chat.unavailable_user')),
    ).toBeInTheDocument();
    expect(screen.queryByText('bob')).not.toBeInTheDocument();
    // The conversation still opens and reads as it did.
    expect(screen.getByText('old message')).toBeInTheDocument();
  });

  it('filters conversations by name', async () => {
    const { i18n } = renderWithProviders(<ConversationList />);
    await screen.findByText('ana');

    fireEvent.change(screen.getByPlaceholderText(i18n!.t('chat.search')), {
      target: { value: 'le' },
    });

    expect(screen.queryByText('ana')).not.toBeInTheDocument();
    expect(screen.getByText('leo')).toBeInTheDocument();
  });

  it('moves a conversation to the top with its new message as it arrives', async () => {
    renderWithProviders(<ConversationList />);
    await screen.findByText('ana');
    expect(order()).toEqual(['/direct/inbox/t/c1', '/direct/inbox/t/c2']);

    act(() => {
      handlers.get('receiveMessage')!({
        id: 'm-new',
        conversationId: 'c2',
        content: 'just now from leo',
        senderId: 'p-c2',
        createdAt: '2026-10-01T11:00:00.000Z',
      });
    });

    await waitFor(() =>
      expect(order()).toEqual(['/direct/inbox/t/c2', '/direct/inbox/t/c1']),
    );
    expect(screen.getByText(/just now from leo/)).toBeInTheDocument();
    // The previous message was not overwritten by the new one.
    expect(chatApi.getConversationPage).toHaveBeenCalledTimes(2);
  });

  it('a repeated or late event for an older message does not reorder the inbox', async () => {
    renderWithProviders(<ConversationList />);
    await screen.findByText('ana');

    act(() => {
      // Repeat of the message c2 already shows.
      handlers.get('receiveMessage')!({
        id: 'm-c2',
        conversationId: 'c2',
        content: 'second',
        senderId: 'p-c2',
        createdAt: '2026-10-01T10:00:00.000Z',
      });
      // A late event for a message older than c2's latest one.
      handlers.get('receiveMessage')!({
        id: 'm-old',
        conversationId: 'c2',
        content: 'from yesterday',
        senderId: 'p-c2',
        createdAt: '2026-09-30T10:00:00.000Z',
      });
    });

    expect(order()).toEqual(['/direct/inbox/t/c1', '/direct/inbox/t/c2']);
    expect(screen.getByText(/second/)).toBeInTheDocument();
    expect(screen.queryByText(/from yesterday/)).not.toBeInTheDocument();
  });

  it.each([
    ['a photo', { url: '/p.jpg', mediaType: 'image' }, 'Sent an image'],
    ['a post', { postId: 'post-1' }, 'Shared a post'],
    ['a deleted message', { isDeleted: true }, 'This message was deleted'],
    ['nothing written', {}, 'Started a chat'],
  ])('says one thing of %s sent without text', async (_name, over, text) => {
    renderWithProviders(<ConversationList />);
    await screen.findByText('ana');

    act(() => {
      handlers.get('receiveMessage')!({
        id: 'm-x',
        conversationId: 'c2',
        content: '',
        senderId: 'p-c2',
        createdAt: '2026-10-01T11:00:00.000Z',
        ...over,
      });
    });

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('a notice from the app is never the latest message: the inbox keeps its order and preview', async () => {
    renderWithProviders(<ConversationList />);
    await screen.findByText('ana');
    const callsBefore = vi.mocked(chatApi.getConversationPage).mock.calls
      .length;

    act(() => {
      handlers.get('receiveMessage')!({
        id: 'n-1',
        conversationId: 'c2',
        content: '',
        kind: 'ADMIN_GRANTED',
        senderId: 'p-c2',
        createdAt: '2026-10-01T11:00:00.000Z',
      });
      // Nor does one for a conversation the list does not know load it.
      handlers.get('receiveMessage')!({
        id: 'n-2',
        conversationId: 'c-new',
        content: '',
        kind: 'ADMIN_GRANTED',
        senderId: 'p-new',
        createdAt: '2026-10-01T11:00:00.000Z',
      });
    });

    expect(order()).toEqual(['/direct/inbox/t/c1', '/direct/inbox/t/c2']);
    expect(screen.getByText(/second/)).toBeInTheDocument();
    expect(vi.mocked(chatApi.getConversationPage).mock.calls.length).toBe(
      callsBefore,
    );
  });

  it('loads a conversation it does not know yet when a message arrives for it', async () => {
    renderWithProviders(<ConversationList />);
    await screen.findByText('ana');

    act(() => {
      handlers.get('receiveMessage')!({
        id: 'm-x',
        conversationId: 'c-new',
        content: 'hi',
        senderId: 'p-new',
        createdAt: '2026-10-01T11:00:00.000Z',
      });
    });

    await waitFor(() =>
      expect(
        vi.mocked(chatApi.getConversationPage).mock.calls.length,
      ).toBeGreaterThan(2),
    );
  });

  it('removes a conversation deleted elsewhere', async () => {
    renderWithProviders(<ConversationList />);
    await screen.findByText('ana');

    act(() => {
      handlers.get('conversationDeleted')!({ conversationId: 'c1' });
    });

    await waitFor(() =>
      expect(screen.queryByText('ana')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('leo')).toBeInTheDocument();
  });

  it('follows a group that changes, in its place, and drops one the person was taken out of', async () => {
    const group = (id: string, name: string) => ({
      ...conv(id, 'ana', 'hello'),
      isGroup: true,
      name,
    });
    vi.mocked(chatApi.getConversationPage).mockResolvedValue({
      data: {
        items: [group('g1', 'Trip'), group('g2', 'Work')],
        nextCursor: null,
      },
    } as never);
    renderWithProviders(<ConversationList />);
    await screen.findByText('Trip');

    act(() => {
      const { messages: _messages, ...changed } = group('g2', 'Office');
      handlers.get('conversation_updated')!(changed);
    });
    expect(await screen.findByText('Office')).toBeInTheDocument();
    expect(screen.queryByText('Work')).not.toBeInTheDocument();
    expect(order()).toEqual(['/direct/inbox/t/g1', '/direct/inbox/t/g2']);
    expect(screen.getAllByText(/hello/)).toHaveLength(2);

    act(() => {
      handlers.get('conversation_updated')!({
        ...group('g1', 'Trip'),
        participants: [{ profileId: 'p-g1' }],
      });
    });
    await waitFor(() =>
      expect(screen.queryByText('Trip')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Office')).toBeInTheDocument();
  });

  describe('a page at a time', () => {
    // The inbox in two pages; the requests in one, with more to read.
    beforeEach(() => {
      vi.mocked(chatApi.getConversationPage).mockImplementation(((
        folder: string,
        cursor?: string | null,
      ) =>
        Promise.resolve({
          data:
            folder === 'requests'
              ? { items: [conv('c9', 'stranger', 'hola')], nextCursor: 'r2' }
              : cursor === 'p2'
                ? { items: [conv('c3', 'eva', 'older')], nextCursor: null }
                : {
                    items: [
                      conv('c1', 'ana', 'first'),
                      conv('c2', 'leo', 'second'),
                    ],
                    nextCursor: 'p2',
                  },
        })) as never);
    });

    it('reads the next page when the end of the list comes into view', async () => {
      renderWithProviders(<ConversationList />);

      expect(await screen.findByText('eva')).toBeInTheDocument();
      expect(chatApi.getConversationPage).toHaveBeenCalledWith('inbox', 'p2');
      expect(order()).toEqual([
        '/direct/inbox/t/c1',
        '/direct/inbox/t/c2',
        '/direct/inbox/t/c3',
      ]);
    });

    it('says there are more requests than it has read', async () => {
      renderWithProviders(<ConversationList />);
      await screen.findByText('ana');

      expect(await screen.findByText('1+')).toBeInTheDocument();
    });

    it('moves a conversation from a later page to the top when a message arrives', async () => {
      renderWithProviders(<ConversationList />);
      await screen.findByText('eva');

      act(() => {
        handlers.get('receiveMessage')!({
          id: 'm-new',
          conversationId: 'c3',
          content: 'eva is back',
          senderId: 'p-c3',
          createdAt: '2026-10-01T11:00:00.000Z',
        });
      });

      await waitFor(() =>
        expect(order()).toEqual([
          '/direct/inbox/t/c3',
          '/direct/inbox/t/c1',
          '/direct/inbox/t/c2',
        ]),
      );
      expect(screen.getByText(/eva is back/)).toBeInTheDocument();
    });
  });
});
