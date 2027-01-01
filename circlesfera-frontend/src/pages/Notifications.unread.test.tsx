import { act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Sidebar from '../components/navigation/Sidebar';
import { chatApi, notificationsApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import { useNotificationsStore } from '../stores/notificationsStore';
import { renderWithProviders } from '../test/test-utils';
import Notifications from './Notifications';

vi.mock('framer-motion', async () =>
  (await import('../test/still-motion')).stillMotion(),
);
vi.mock('../services', () => ({
  chatApi: { getUnreadCount: vi.fn() },
  notificationsApi: {
    getAll: vi.fn(),
    getUnreadCount: vi.fn(),
    markAllAsRead: vi.fn(),
  },
}));
vi.mock('../components/notifications/PendingFollowRequests', () => ({
  default: () => null,
}));

describe('Notifications, and the count of the menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationsStore.setState({ unreadCount: 0, liveNotifications: [] });
    useAuthStore.setState({
      profile: { id: 'me', username: 'me' } as never,
      isAuthenticated: true,
    });
    vi.mocked(chatApi.getUnreadCount).mockResolvedValue({
      data: { count: 0 },
    } as never);
    vi.mocked(notificationsApi.getAll).mockResolvedValue({
      data: { data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 1 } },
    } as never);
  });

  it('leaves none waiting when the page is the first thing opened', async () => {
    // The menu asks how many wait before the server has marked them as read,
    // and hears it after.
    let marked!: () => void;
    let waiting = 5;
    vi.mocked(notificationsApi.markAllAsRead).mockReturnValue(
      new Promise((done) => {
        marked = () => {
          waiting = 0;
          done(undefined as never);
        };
      }),
    );
    vi.mocked(notificationsApi.getUnreadCount).mockImplementation(
      async () => ({ data: { count: waiting } }) as never,
    );
    renderWithProviders(
      <>
        <Sidebar />
        <Notifications />
      </>,
    );
    const shown = () => useNotificationsStore.getState().unreadCount;
    await waitFor(() => expect(shown()).toBe(5));

    marked();

    await waitFor(() => expect(shown()).toBe(0));
  });

  it('takes no count asked for before they were marked as read', async () => {
    // The first count is still on its way when the server marks them.
    let first!: (answer: unknown) => void;
    vi.mocked(notificationsApi.markAllAsRead).mockResolvedValue(
      undefined as never,
    );
    vi.mocked(notificationsApi.getUnreadCount)
      .mockReturnValueOnce(
        new Promise((done) => {
          first = done;
        }) as never,
      )
      .mockResolvedValue({ data: { count: 0 } } as never);
    renderWithProviders(
      <>
        <Sidebar />
        <Notifications />
      </>,
    );
    await waitFor(() =>
      expect(notificationsApi.getUnreadCount).toHaveBeenCalledTimes(2),
    );

    await act(async () => first({ data: { count: 5 } }));

    expect(useNotificationsStore.getState().unreadCount).toBe(0);
  });
});
