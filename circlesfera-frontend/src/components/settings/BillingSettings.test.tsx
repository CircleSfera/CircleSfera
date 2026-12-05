import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentsApi } from '../../services/payments.service';
import { profileApi } from '../../services/profile.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import BillingSettings from './BillingSettings';

vi.mock('../../services/payments.service', () => ({
  paymentsApi: {
    getBillingStatus: vi.fn(),
    getBillingPortalUrl: vi.fn(),
    cancelPlan: vi.fn(),
    resumePlan: vi.fn(),
    withdrawPlan: vi.fn(),
  },
}));
vi.mock('react-hot-toast', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

vi.mock('../../services/profile.service', () => ({
  profileApi: { getMyProfiles: vi.fn() },
}));
const switchProfileMock = vi.fn().mockResolvedValue(undefined);

const originalLocation = window.location;
const assign = vi.fn();
const location = { href: '/', assign };

describe('BillingSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    location.href = '/';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: location,
    });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('says whose plan it is, and lists the plans of the other profiles with the way to manage them', async () => {
    useAuthStore.setState({ profile: { username: 'ana' } as never });
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      otherProfiles: [
        { profileId: 'p-2', username: 'ana.shop', planName: 'Business' },
      ],
    });
    vi.mocked(paymentsApi.getBillingPortalUrl).mockResolvedValue({
      url: 'https://billing.example/portal',
    });
    const { i18n } = renderWithProviders(<BillingSettings />);

    expect(
      await screen.findByText(
        i18n!.t('settings.billing.subtitle_profile', { username: 'ana' }),
      ),
    ).toBeInTheDocument();
    // This profile has no plan; another one of the person does.
    expect(screen.getByText(i18n!.t('settings.billing.free'))).toBeVisible();
    expect(screen.getByText('@ana.shop')).toBeVisible();
    expect(screen.getByText('Business')).toBeVisible();

    // One payer: the billing of the other profile is reached from here too.
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.billing.manage') }),
    );
    await waitFor(() =>
      expect(location.href).toBe('https://billing.example/portal'),
    );
  });

  it('shows a founding creator free year as free until its end, with no price, renewal or withdrawal', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      otherProfiles: [],
      subscription: {
        planName: 'Verified',
        status: 'TRIALING',
        foundingCreatorYear: true,
        // The plan's own price, not one written in the text.
        priceCents: 599,
        currency: 'EUR',
        billingInterval: 'month',
        currentPeriodEnd: '2027-11-25T10:00:00Z',
        cancelAtPeriodEnd: false,
        withdrawableUntil: null,
        yearlyPriceCents: null,
      },
    });
    const { i18n } = renderWithProviders(<BillingSettings />);
    const t = i18n!.t.bind(i18n);

    const line = await screen.findByTestId('billing-free-year');
    expect(line).toHaveTextContent('2027');
    // What happens at its end (owner decision A): with a saved card it
    // continues at the monthly price with VAT; without one it ends.
    expect(line).toHaveTextContent('€5.99 a month, VAT included');
    expect(line).not.toHaveTextContent('4.99');
    expect(line).toHaveTextContent('ends by itself');
    // No price line of a running plan.
    expect(screen.queryByText(/a month$/)).toBeNull();
    // No renewal line either, with its date or without.
    expect(
      screen.queryByText(t('settings.billing.renews_on'), { exact: false }),
    ).toBeNull();
    // It can be cancelled like any plan.
    expect(
      screen.getByRole('button', { name: t('settings.billing.cancel') }),
    ).toBeVisible();
  });

  it.each([
    [
      'whose VAT cannot be worked out, with why and no way to resume it',
      false,
      false,
      'billing address',
    ],
    ['cancelled by the person, which can be resumed', true, true, ''],
  ])(
    'shows a free year %s as ending, with nothing charged',
    async (_what, renewable, resumable, why) => {
      // Resume is offered only before the year's end: the clock is pinned.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-25T10:00:00Z'));
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
        hasActiveSubscription: true,
        otherProfiles: [],
        subscription: {
          planName: 'Verified',
          status: 'TRIALING',
          foundingCreatorYear: true,
          freeYearRenewable: renewable,
          priceCents: 499,
          currency: 'EUR',
          billingInterval: 'month',
          currentPeriodEnd: '2027-11-25T10:00:00Z',
          cancelAtPeriodEnd: true,
          withdrawableUntil: null,
          yearlyPriceCents: null,
        },
      });
      const { i18n } = renderWithProviders(<BillingSettings />);
      const t = i18n!.t.bind(i18n);

      const line = await screen.findByTestId('billing-free-year');
      expect(line).toHaveTextContent('nothing is charged');
      expect(line).toHaveTextContent('choose it in Plans');
      // It never says it may go on: an ending year stays ending.
      expect(line).not.toHaveTextContent('VAT included');
      expect(line).not.toHaveTextContent('continues');
      if (why) expect(line).toHaveTextContent(why);
      else expect(line).not.toHaveTextContent('billing address');
      expect(
        screen.queryByRole('button', { name: t('settings.billing.resume') }) !==
          null,
      ).toBe(resumable);
      vi.useRealTimers();
    },
  );

  it('offers to switch to the Profile a link names, when it is another of the person’s own', async () => {
    useAuthStore.setState({
      profile: { id: 'p-1', username: 'ana' } as never,
      switchProfile: switchProfileMock,
    });
    vi.mocked(profileApi.getMyProfiles).mockResolvedValue({
      data: [
        { id: 'p-1', username: 'ana' },
        { id: 'p-2', username: 'ana.edits' },
      ],
    } as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      otherProfiles: [],
    });
    const { i18n } = renderWithProviders(<BillingSettings />, {
      routerProps: {
        initialEntries: ['/accounts/billing?profile=p-2'],
      } as never,
    });

    const card = await screen.findByTestId('billing-other-profile');
    expect(card).toHaveTextContent('@ana.edits');
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.billing.switch_to_profile', {
          username: 'ana.edits',
        }),
      }),
    );
    await waitFor(() => expect(switchProfileMock).toHaveBeenCalledWith('p-2'));
    expect(assign).toHaveBeenCalledWith('/accounts/billing');
  });

  it.each([
    ['a Profile that is not the person’s', 'p-9'],
    ['the Profile in use', 'p-1'],
  ])('offers nothing for %s', async (_what, named) => {
    useAuthStore.setState({
      profile: { id: 'p-1', username: 'ana' } as never,
      switchProfile: switchProfileMock,
    });
    vi.mocked(profileApi.getMyProfiles).mockResolvedValue({
      data: [{ id: 'p-1', username: 'ana' }],
    } as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      otherProfiles: [],
    });
    const { i18n } = renderWithProviders(<BillingSettings />, {
      routerProps: {
        initialEntries: [`/accounts/billing?profile=${named}`],
      } as never,
    });

    await screen.findByText(i18n!.t('settings.billing.free'));
    expect(screen.queryByTestId('billing-other-profile')).toBeNull();
    expect(switchProfileMock).not.toHaveBeenCalled();
  });

  it('shows no list of other profiles when none has a plan', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      otherProfiles: [],
    });
    const { i18n } = renderWithProviders(<BillingSettings />);

    await screen.findByText(i18n!.t('settings.billing.free'));
    expect(
      screen.queryByText(i18n!.t('settings.billing.other_profiles')),
    ).not.toBeInTheDocument();
  });

  it('a free account sees the free plan and goes to the plans page', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
    });
    const { i18n } = renderWithProviders(<BillingSettings />);

    expect(
      await screen.findByText(i18n!.t('settings.billing.free')),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.billing.view_plans'),
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/pricing');
    expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
  });

  it('lists as benefits only what a plan includes today, named as the plans page names it', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
    });
    const { i18n } = renderWithProviders(<BillingSettings />);
    const t = i18n!.t.bind(i18n);

    expect(
      await screen.findByText(t('pricingPage.features.advanced_analytics')),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Come with Elite Creator and Business.'),
    ).toBeInTheDocument();
    // The four plans give a verified badge; the Edits Studio Pro add-on
    // does not.
    expect(
      screen.getByText(
        'Comes with Verified, Premium, Elite Creator and Business.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Comes with any plan.')).not.toBeInTheDocument();
    expect(screen.queryByText('Pro insights')).not.toBeInTheDocument();
    expect(screen.queryByText('Included in Verified')).not.toBeInTheDocument();
  });

  it('a subscriber sees the plan, its renewal and opens the billing portal', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    vi.mocked(paymentsApi.getBillingPortalUrl).mockResolvedValue({
      url: 'https://billing.stripe.com/session/x',
    });
    const { i18n } = renderWithProviders(<BillingSettings />);

    expect(await screen.findByText('Premium')).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('settings.billing.renews_on'), { exact: false }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.billing.manage') }),
    );

    await waitFor(() =>
      expect(location.href).toBe('https://billing.stripe.com/session/x'),
    );
  });

  describe('withdrawal within 14 days', () => {
    const plan = (withdrawableUntil: string | null) => ({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-12-01T00:00:00.000Z',
        cancelAtPeriodEnd: false,
        withdrawableUntil,
      },
    });

    it('offers it with the last day, and withdraws the plan after the confirmation', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(
        plan('2026-11-15T12:00:00.000Z'),
      );
      vi.mocked(paymentsApi.withdrawPlan).mockResolvedValue(plan(null));
      renderWithProviders(<BillingSettings />);

      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Withdraw from the contract here',
        }),
      );
      expect(screen.getByTestId('plan-withdrawal')).toHaveTextContent(
        'November 15, 2026',
      );
      expect(screen.getByRole('dialog')).toHaveTextContent('Premium ends now');
      expect(paymentsApi.withdrawPlan).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Yes, withdraw' }));

      await waitFor(() =>
        expect(paymentsApi.withdrawPlan).toHaveBeenCalledTimes(1),
      );
    });

    it('is not offered once the 14 days have passed', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(plan(null));
      renderWithProviders(<BillingSettings />);

      await screen.findByText('Premium');
      expect(screen.queryByTestId('plan-withdrawal')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', {
          name: 'Withdraw from the contract here',
        }),
      ).not.toBeInTheDocument();
    });
  });

  it('cancels in two steps, and then says when the plan ends', async () => {
    const active = {
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    };
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(active);
    vi.mocked(paymentsApi.cancelPlan).mockResolvedValue({
      ...active,
      subscription: { ...active.subscription, cancelAtPeriodEnd: true },
    });
    const { i18n } = renderWithProviders(<BillingSettings />);
    const t = (k: string) => i18n!.t(`settings.billing.${k}`);

    fireEvent.click(await screen.findByRole('button', { name: t('cancel') }));
    // The first step only asks.
    expect(paymentsApi.cancelPlan).not.toHaveBeenCalled();
    expect(
      screen.getByText(/every feature of Premium/, { selector: 'p' }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: t('cancel_confirm_button') }),
    );

    await waitFor(() =>
      expect(paymentsApi.cancelPlan).toHaveBeenCalledTimes(1),
    );
    expect(
      await screen.findByText(t('cancels_on'), { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: t('cancel') }),
    ).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(t('cancel_done'));
  });

  it('a plan with a payment overdue can be cancelled too', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      subscription: {
        planName: 'Premium',
        status: 'PAST_DUE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    const { i18n } = renderWithProviders(<BillingSettings />);

    expect(
      await screen.findByRole('button', {
        name: i18n!.t('settings.billing.cancel'),
      }),
    ).toBeInTheDocument();
  });

  it('shows the end date in UTC, as the email does', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-01T00:00:00.000Z',
        cancelAtPeriodEnd: true,
      },
    });
    const { i18n } = renderWithProviders(<BillingSettings />);
    const expected = new Date('2026-11-01T00:00:00.000Z').toLocaleDateString(
      i18n!.language,
      { dateStyle: 'long', timeZone: 'UTC' },
    );

    expect(
      await screen.findByText(expected, { exact: false }),
    ).toBeInTheDocument();
  });

  it('keeping the plan at the second step cancels nothing', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    const { i18n } = renderWithProviders(<BillingSettings />);
    const t = (k: string) => i18n!.t(`settings.billing.${k}`);

    fireEvent.click(await screen.findByRole('button', { name: t('cancel') }));
    fireEvent.click(screen.getByRole('button', { name: t('cancel_keep') }));

    expect(paymentsApi.cancelPlan).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: t('cancel') }),
    ).toBeInTheDocument();
  });

  it('says so when the plan cannot be cancelled', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    vi.mocked(paymentsApi.cancelPlan).mockRejectedValue(new Error('no'));
    const { i18n } = renderWithProviders(<BillingSettings />);
    const t = (k: string) => i18n!.t(`settings.billing.${k}`);

    fireEvent.click(await screen.findByRole('button', { name: t('cancel') }));
    fireEvent.click(
      screen.getByRole('button', { name: t('cancel_confirm_button') }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t('cancel_error')),
    );
  });

  it('says when a cancelled subscription ends', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: true,
      },
    });
    const { i18n } = renderWithProviders(<BillingSettings />);

    expect(
      await screen.findByText(i18n!.t('settings.billing.cancels_on'), {
        exact: false,
      }),
    ).toBeInTheDocument();
  });

  describe('resuming a cancelled plan', () => {
    const inDays = (days: number) =>
      new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
    const cancelled = (over: Record<string, unknown> = {}) => ({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: inDays(10),
        cancelAtPeriodEnd: true,
        ...over,
      },
    });

    it('resumes it in one step, and then says when it renews', async () => {
      const status = cancelled();
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(status);
      vi.mocked(paymentsApi.resumePlan).mockResolvedValue({
        ...status,
        subscription: { ...status.subscription, cancelAtPeriodEnd: false },
      });
      const { i18n } = renderWithProviders(<BillingSettings />);
      const t = (k: string) => i18n!.t(`settings.billing.${k}`);

      fireEvent.click(await screen.findByRole('button', { name: t('resume') }));

      await waitFor(() =>
        expect(paymentsApi.resumePlan).toHaveBeenCalledTimes(1),
      );
      expect(
        await screen.findByText(t('renews_on'), { exact: false }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: t('resume') }),
      ).not.toBeInTheDocument();
      // Once resumed, it can be cancelled again.
      expect(screen.getByRole('button', { name: t('cancel') })).toBeVisible();
      expect(toast.success).toHaveBeenCalledWith(t('resume_done'));
    });

    it('is not offered for a plan that is not cancelled, has ended, or whose renewal failed', async () => {
      for (const over of [
        { cancelAtPeriodEnd: false },
        { currentPeriodEnd: inDays(-1) },
        { status: 'PAST_DUE' },
      ]) {
        vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(
          cancelled(over),
        );
        const { i18n, unmount } = renderWithProviders(<BillingSettings />);
        await screen.findByText('Premium');
        expect(
          screen.queryByRole('button', {
            name: i18n!.t('settings.billing.resume'),
          }),
        ).not.toBeInTheDocument();
        unmount();
      }
    });

    it('says so when the plan cannot be resumed', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(cancelled());
      vi.mocked(paymentsApi.resumePlan).mockRejectedValue(new Error('no'));
      const { i18n } = renderWithProviders(<BillingSettings />);
      const t = (k: string) => i18n!.t(`settings.billing.${k}`);

      fireEvent.click(await screen.findByRole('button', { name: t('resume') }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(t('resume_error')),
      );
    });
  });

  it('reports a portal failure and stays on the page', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planName: 'Premium', status: 'ACTIVE' },
    });
    vi.mocked(paymentsApi.getBillingPortalUrl).mockRejectedValue(
      new Error('stripe down'),
    );
    const { i18n } = renderWithProviders(<BillingSettings />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.billing.manage'),
      }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('settings.billing.portal_error'),
      ),
    );
    expect(location.href).toBe('/');
  });

  it.each([
    ['ACTIVE', 'status_active'],
    ['TRIALING', 'status_trialing'],
    ['PAST_DUE', 'status_past_due'],
    ['INCOMPLETE', 'status_incomplete'],
    ['CANCELLED', 'status_cancelled'],
    ['EXPIRED', 'status_expired'],
  ])('shows the %s status in the app language', async (status, key) => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: status === 'ACTIVE',
      subscription: { planName: 'Premium', status },
    });
    const { i18n } = renderWithProviders(<BillingSettings />, { lng: 'es' });

    expect(
      await screen.findByText(i18n!.t(`settings.billing.${key}`)),
    ).toBeInTheDocument();
    expect(screen.queryByText(status)).not.toBeInTheDocument();
  });

  it('writes the renewal date in the app language', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T12:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    renderWithProviders(<BillingSettings />, { lng: 'es' });

    expect(
      await screen.findByText(/6 de noviembre de 2026/),
    ).toBeInTheDocument();
  });
});
