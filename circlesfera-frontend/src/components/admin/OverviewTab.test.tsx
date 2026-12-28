import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import { renderWithProviders } from '../../test/test-utils';
import OverviewTab from './OverviewTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: {
    getMonetizationAnalytics: vi.fn(),
    getSupportTickets: vi.fn(),
    getPromotions: vi.fn(),
    getDisputes: vi.fn(),
    getHandRefunds: vi.fn(),
    getOverviewWeek: vi.fn(),
  },
}));

const total = (n: number) => ({ data: { data: [], meta: { total: n } } });
const withPermissions = (...permissions: string[]) =>
  useAdminAuthStore.setState({
    hasPermission: (key: string) => permissions.includes(key),
  } as never);

describe('OverviewTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adminApi.getMonetizationAnalytics).mockResolvedValue({
      data: {
        activeMRR: 79.97,
        totalSubscriptions: 3,
        tierDistribution: {
          PLUS: 1,
          ELITE: 0,
          BUSINESS: 1,
          VERIFIED: 0,
          PREMIUM: 1,
          STUDIO_PRO: 0,
        },
        subscriptionGrowth: 0,
      },
    } as never);
    vi.mocked(adminApi.getSupportTickets).mockImplementation(((
      _page: number,
      _limit: number,
      status: string,
      _category: string,
      team?: { target?: string },
    ) =>
      Promise.resolve(
        total(team?.target === 'past' ? 2 : status === 'OPEN' ? 4 : 1),
      )) as never);
    vi.mocked(adminApi.getPromotions).mockImplementation(((
      _page: number,
      _limit: number,
      status: string,
    ) => Promise.resolve(total(status === 'ACTIVE' ? 6 : 9))) as never);
    vi.mocked(adminApi.getOverviewWeek).mockImplementation(((part: string) =>
      Promise.resolve({
        data: {
          payments: {
            subscriptions: { current: 2, previous: 0 },
            disputes: { current: 1, previous: 3 },
          },
          support: { tickets: { current: 4, previous: 4 } },
          promotions: { promotions: { current: 0, previous: 1 } },
        }[part],
      })) as never);
    vi.mocked(adminApi.getDisputes).mockResolvedValue({
      data: { data: [], meta: { total: 2, openCount: 2 } },
    } as never);
    vi.mocked(adminApi.getHandRefunds).mockResolvedValue(total(5) as never);
  });

  it('shows every figure to an operator with every permission, each linked to its section', async () => {
    withPermissions('payments', 'support', 'content');
    renderWithProviders(<OverviewTab />);

    const subscriptions = await screen.findByRole('link', {
      name: /Active subscriptions/,
    });
    await waitFor(() => expect(subscriptions).toHaveTextContent('3'));
    expect(subscriptions).toHaveAttribute('href', '/subscriptions');
    expect(subscriptions).toHaveTextContent(
      'Plus 1 · Creator 0 · Business 1 · No longer sold 1',
    );

    expect(
      screen.getByRole('link', { name: /Monthly recurring revenue/ }),
    ).toHaveTextContent(/79[.,]97/);

    const disputes = screen.getByRole('link', { name: /Open disputes/ });
    await waitFor(() => expect(disputes).toHaveTextContent('2'));
    expect(disputes).toHaveAttribute('href', '/disputes');

    const refunds = screen.getByRole('link', { name: /Refunds by hand/ });
    await waitFor(() => expect(refunds).toHaveTextContent('5'));
    expect(refunds).toHaveAttribute('href', '/refunds');

    const tickets = screen.getByRole('link', { name: /Open tickets/ });
    await waitFor(() => expect(tickets).toHaveTextContent('4'));
    expect(tickets).toHaveTextContent('2 past target · 1 with moderation');
    expect(tickets).toHaveAttribute('href', '/support');

    const promotions = screen.getByRole('link', {
      name: /Promotions running/,
    });
    await waitFor(() => expect(promotions).toHaveTextContent('6'));
    expect(promotions).toHaveAttribute('href', '/promotions');
  });

  it('puts what waits for someone before what is calm, and the business after', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue({
      data: { data: [], meta: { total: 0, openCount: 0 } },
    } as never);
    vi.mocked(adminApi.getHandRefunds).mockResolvedValue(total(0) as never);
    withPermissions('payments', 'support', 'content');
    renderWithProviders(<OverviewTab />);

    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: /Promotions running/ }),
      ).toHaveTextContent('6'),
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole('link').map((link) => link.getAttribute('href')),
      ).toEqual([
        '/support',
        '/disputes',
        '/refunds',
        '/promotions',
        '/subscriptions',
        '/monetization',
      ]),
    );
    expect(
      screen.getByRole('heading', { name: 'Waiting for someone' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'The business' }),
    ).toBeInTheDocument();
  });

  it('names no business to an operator who may not see it', async () => {
    withPermissions('support');
    renderWithProviders(<OverviewTab />);

    await screen.findByRole('link', { name: /Open tickets/ });
    expect(screen.queryByRole('heading', { name: 'The business' })).toBeNull();
  });

  it('says under each figure what came in this week against the week before', async () => {
    withPermissions('payments', 'support', 'content');
    renderWithProviders(<OverviewTab />);

    const disputes = await screen.findByRole('link', { name: /Open disputes/ });
    await waitFor(() =>
      expect(disputes).toHaveTextContent(
        '1 came in this week · 3 the week before',
      ),
    );
    expect(
      screen.getByRole('link', { name: /Active subscriptions/ }),
    ).toHaveTextContent('2 came in this week · 0 the week before');
    expect(
      screen.getByRole('link', { name: /Open tickets/ }),
    ).toHaveTextContent('4 came in this week · 4 the week before');
    // The income has no stored past to compare with.
    expect(
      screen.getByRole('link', { name: /Monthly recurring revenue/ }),
    ).not.toHaveTextContent('this week');
  });

  it('asks for the week of a part only with the permission of its section', async () => {
    withPermissions('support');
    renderWithProviders(<OverviewTab />);

    const tickets = await screen.findByRole('link', { name: /Open tickets/ });
    await waitFor(() => expect(tickets).toHaveTextContent('this week'));
    expect(adminApi.getOverviewWeek).toHaveBeenCalledTimes(1);
    expect(adminApi.getOverviewWeek).toHaveBeenCalledWith('support');
  });

  it('shows and asks for only what the operator may see', async () => {
    withPermissions('support');
    renderWithProviders(<OverviewTab />);

    expect(
      await screen.findByRole('link', { name: /Open tickets/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /subscriptions/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Promotions/ })).toBeNull();
    expect(adminApi.getMonetizationAnalytics).not.toHaveBeenCalled();
    expect(adminApi.getPromotions).not.toHaveBeenCalled();
    expect(adminApi.getDisputes).not.toHaveBeenCalled();
    expect(adminApi.getHandRefunds).not.toHaveBeenCalled();
  });
});
