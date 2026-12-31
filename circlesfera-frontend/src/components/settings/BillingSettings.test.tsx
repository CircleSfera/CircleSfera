import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentsApi } from '../../services/payments.service';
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
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

const originalLocation = window.location;
const location = { href: '/' };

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
      screen.getByText('Come with Creator and Business.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Comes with Plus, Creator and Business.'),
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

  it('cancels in the app; the portal button is for the card, billing details and invoices only', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Premium',
        status: 'ACTIVE',
        currentPeriodEnd: '2026-11-06T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    renderWithProviders(<BillingSettings />, { lng: 'es' });

    expect(
      await screen.findByRole('button', { name: 'Cancelar plan' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Tarjeta y facturación' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Gestionar facturación/ }),
    ).not.toBeInTheDocument();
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

    it('offers to verify the identity when the age has to be shown first', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(cancelled());
      vi.mocked(paymentsApi.resumePlan).mockRejectedValue({
        status: 403,
        data: { errorCode: 'PAYER_AGE_PROOF_REQUIRED' },
      });
      const { i18n } = renderWithProviders(<BillingSettings />);

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('settings.billing.resume'),
        }),
      );

      // The notice with the way to verify it, not an error alone.
      await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
      expect(toast.error).not.toHaveBeenCalled();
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

    it('with a lower-priced plan coming, says that it moves to it that day', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue(
        cancelled({ nextPlan: { id: 'p', name: 'Plus', priceCents: 399 } }),
      );
      renderWithProviders(<BillingSettings />);
      expect(
        await screen.findByText(/If you resume it, it moves to Plus that day/),
      ).toBeVisible();
      expect(screen.queryByTestId('next-plan')).toBeNull();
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
