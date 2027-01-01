import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatApi, notificationsApi } from '../../services';
import { useAuthStore } from '../../stores/authStore';
import { useNotificationsStore } from '../../stores/notificationsStore';
import { useSocketStore } from '../../stores/socketStore';
import { renderWithProviders } from '../../test/test-utils';
import { queryKeys } from '../../utils/queryKeys';
import Sidebar from '../navigation/Sidebar';
import ConversationList from './ConversationList';

vi.mock('framer-motion', async () =>
  (await import('../../test/still-motion')).stillMotion(),
);
vi.mock('../../services/chat.service', () => ({
  chatApi: { getConversationPage: vi.fn(), getUnreadCount: vi.fn() },
}));
vi.mock('../../services/notifications.service', () => ({
  notificationsApi: { getUnreadCount: vi.fn() },
}));

// The menu and the list of chats are on the screen together, and both say how
// many messages wait.
describe('How many messages wait', () => {
  const waiting = (count: number) =>
    vi
      .mocked(chatApi.getUnreadCount)
      .mockResolvedValue({ data: { count } } as never);
  const inMenu = () =>
    within(screen.getByRole('link', { name: 'Messages' })).queryAllByText(
      /\d/,
    )[0]?.textContent;
  const inList = () =>
    within(screen.getByRole('button', { name: /^Inbox/ })).queryByText(/\d/)
      ?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    useSocketStore.setState({ socket: null });
    useNotificationsStore.setState({ unreadCount: 0, unreadMessagesCount: 0 });
    useAuthStore.setState({
      profile: { id: 'me', username: 'me' } as never,
      isAuthenticated: true,
    });
    vi.mocked(notificationsApi.getUnreadCount).mockResolvedValue({
      data: { count: 0 },
    } as never);
    vi.mocked(chatApi.getConversationPage).mockResolvedValue({
      data: { items: [], nextCursor: null },
    } as never);
  });

  it('is counted again on opening the list, as the count of a message may have failed', async () => {
    waiting(0);
    const { queryClient, rerender } = renderWithProviders(<Sidebar />, {
      lng: 'en',
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(inMenu()).toBeUndefined();

    waiting(1);
    rerender(
      <>
        <Sidebar />
        <ConversationList />
      </>,
    );
    await waitFor(() => expect([inMenu(), inList()]).toEqual(['1', '1']));
  });

  it('is the same in the menu and in the list, as messages come and are read', async () => {
    waiting(2);
    const { queryClient } = renderWithProviders(
      <>
        <Sidebar />
        <ConversationList />
      </>,
      { lng: 'en' },
    );
    await waitFor(() => expect([inMenu(), inList()]).toEqual(['2', '2']));

    // One more comes, told by the live connection.
    act(() => useNotificationsStore.getState().setUnreadMessagesCount(3));
    expect([inMenu(), inList()]).toEqual(['3', '3']);

    // It is read at once: as many as before wait.
    await act(() =>
      queryClient.invalidateQueries({ queryKey: queryKeys.unreadMessages() }),
    );
    await waitFor(() => expect([inMenu(), inList()]).toEqual(['2', '2']));

    waiting(0);
    await act(() =>
      queryClient.invalidateQueries({ queryKey: queryKeys.unreadMessages() }),
    );
    await waitFor(() =>
      expect([inMenu(), inList()]).toEqual([undefined, undefined]),
    );
  });
});
