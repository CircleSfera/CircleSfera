import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentsApi } from '../../services/payments.service';
import { renderWithProviders } from '../../test/test-utils';
import CreatorPlansTab from './CreatorPlansTab';

const sells = vi.hoisted(() => ({ value: true }));
vi.mock('../../utils/sellsInApp', () => ({ sellsInApp: () => sells.value }));

vi.mock('../payments/WithdrawalConsent', async () =>
  (await import('../../test/withdrawalConsentGiven')).withdrawalConsentGiven(),
);

const auth = vi.hoisted(() => ({
  verificationLevel: undefined as unknown,
  accountType: 'CREATOR',
}));
vi.mock('../../stores/authStore', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ profile: { ...auth } }),
}));

vi.mock('../../services/payments.service', () => ({
  paymentsApi: {
    getPlans: vi.fn(),
    getBillingStatus: vi.fn(),
    createSubscriptionCheckout: vi.fn(),
    getBillingPortalUrl: vi.fn(),
    previewPlanChange: vi.fn(),
  },
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

vi.mock('react-hot-toast', () => {
  const t = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast: t, default: t };
});

// What the server sends of each plan, as the plan catalog sets it.
const KIND: Record<
  string,
  { badge: string; forAccountType: string | null; addOn: boolean }
> = {
  Plus: { badge: 'VERIFIED', forAccountType: null, addOn: false },
  Creator: { badge: 'ELITE', forAccountType: 'CREATOR', addOn: false },
  Business: { badge: 'BUSINESS', forAccountType: 'BUSINESS', addOn: false },
  'Edits Studio Pro': { badge: 'BASIC', forAccountType: null, addOn: true },
};
const plan = (name: string, id: string, priceCents: number) => ({
  id,
  name,
  priceCents,
  currency: 'EUR',
  interval: 'month',
  features: ['feature_one'],
  ...KIND[name],
});

// The shape the API client rejects with: server text in English.
const serverError = (message: string, status = 400) =>
  Object.assign(new Error(message), { status, data: { message } });

const originalLocation = window.location;
const location = { href: '/', origin: 'https://circlesfera.test' };

describe('CreatorPlansTab', () => {
  const onToast = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    auth.verificationLevel = undefined;
    auth.accountType = 'CREATOR';
    location.href = '/';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: location,
    });
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Plus', 'plan-1', 399),
    ] as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('says that a plan is for another type of Profile instead of offering it', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Creator', 'plan-2', 1499),
      plan('Business', 'plan-3', 4999),
    ] as never);
    const { i18n } = renderWithProviders(<CreatorPlansTab onToast={onToast} />);

    expect(
      await screen.findByText(i18n!.t('pricingPage.for_profile.BUSINESS')),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(i18n!.t('pricingPage.for_profile.CREATOR')),
    ).toBeNull();
    expect(
      screen.getAllByRole('button', {
        name: i18n!.t('creator.plans.upgrade_now'),
      }),
    ).toHaveLength(1);
  });

  it('with a plan held, offers no other, and says when it can be chosen', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Plus', 'plan-1', 399),
      plan('Creator', 'plan-2', 1499),
      plan('Business', 'plan-3', 4999),
    ] as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planName: 'Plus', status: 'ACTIVE' },
    });
    const { i18n } = renderWithProviders(<CreatorPlansTab onToast={onToast} />);

    // Once: Business is for another type of profile, which is said instead.
    expect(
      await screen.findByText(/This profile already has Plus\./),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('creator.plans.upgrade_now'),
      }),
    ).toBeNull();
  });

  it('with a plan that can be changed, offers to change it, asking first', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Plus', 'plan-1', 399),
      plan('Creator', 'plan-2', 1499),
    ] as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planId: 'plan-1', planName: 'Plus', changeable: true },
    } as never);
    vi.mocked(paymentsApi.previewPlanChange).mockReturnValue(
      new Promise(() => {}),
    );
    renderWithProviders(<CreatorPlansTab onToast={onToast} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change to Creator' }),
    );
    expect(paymentsApi.previewPlanChange).toHaveBeenCalledWith('plan-2');
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('renders the plan chrome from the catalog, not Spanish fallbacks', async () => {
    const { i18n } = renderWithProviders(<CreatorPlansTab onToast={onToast} />);

    expect(
      await screen.findByText(
        i18n!.t('creator.plans.current_plan', {
          plan: i18n!.t('creator.plans.free_plan'),
        }),
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('€3.99')).toBeInTheDocument();
    expect(screen.getByText('feature one')).toBeInTheDocument();
    expect(i18n!.t('creator.plans.upgrade_now')).toBe('Choose this plan');
    expect(screen.queryByText('Mejorar Ahora')).not.toBeInTheDocument();
  });

  it('in the apps offers no plan to buy', async () => {
    sells.value = false;
    const { i18n } = renderWithProviders(<CreatorPlansTab onToast={onToast} />);

    expect(await screen.findByText('€3.99')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('creator.plans.upgrade_now'),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText(i18n!.t('pricingPage.not_in_app')).length,
    ).toBeGreaterThan(0);
    sells.value = true;
  });

  it('shows Edits Studio Pro as included, not to buy, when the plan has it, and as active when held', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Edits Studio Pro', 'plan-studio', 799),
    ] as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planName: 'Creator', status: 'ACTIVE' },
      studioPro: { includedInPlan: true, subscription: null },
    });
    const { i18n, unmount } = renderWithProviders(
      <CreatorPlansTab onToast={onToast} />,
    );

    expect(
      await screen.findByText(i18n!.t('pricingPage.add_on.included')),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('creator.plans.upgrade_now'),
      }),
    ).not.toBeInTheDocument();
    unmount();

    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planName: 'Plus', status: 'ACTIVE' },
      studioPro: { includedInPlan: false, subscription: { status: 'ACTIVE' } },
    });
    renderWithProviders(<CreatorPlansTab onToast={onToast} />);
    expect(
      await screen.findByText(i18n!.t('creator.plans.active')),
    ).toBeInTheDocument();
  });

  it('with the add-on held, says before paying that a plan including it ends it and refunds its unused part', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      { ...plan('Plus', 'plan-plus', 399), features: ['verified_badge'] },
      {
        ...plan('Creator', 'plan-creator', 1499),
        features: ['verified_badge', 'studio_pro'],
      },
      {
        ...plan('Edits Studio Pro', 'plan-studio', 799),
        features: ['studio_pro'],
      },
    ] as never);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      subscription: null,
      studioPro: { includedInPlan: false, subscription: { status: 'ACTIVE' } },
    });
    renderWithProviders(<CreatorPlansTab onToast={onToast} />, { lng: 'es' });

    expect(
      await screen.findByTestId('plan-plan-creator-add-on-ends'),
    ).toHaveTextContent(
      'Incluye Edits Studio Pro: al elegirlo, tu complemento Edits Studio Pro termina y te devolvemos la parte que no hayas usado.',
    );
    expect(
      screen.queryByTestId('plan-plan-plus-add-on-ends'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('plan-plan-studio-add-on-ends'),
    ).not.toBeInTheDocument();
  });

  it('writes plan prices as currency in Spanish', async () => {
    renderWithProviders(<CreatorPlansTab onToast={onToast} />, {
      lng: 'es',
    });

    expect(await screen.findByText(/^3,99\s€$/)).toBeInTheDocument();
  });

  it('names the plan features in the app language', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      {
        ...plan('Plus', 'plan-1', 399),
        features: ['verified_badge', 'priority_support'],
      },
    ] as never);
    renderWithProviders(<CreatorPlansTab onToast={onToast} />, { lng: 'es' });

    expect(
      await screen.findByText('Insignia de verificación'),
    ).toBeInTheDocument();
    expect(screen.getByText('Soporte prioritario')).toBeInTheDocument();
  });

  describe('plans', () => {
    const renderPlans = () =>
      renderWithProviders(<CreatorPlansTab onToast={onToast} />);

    it('starts the checkout of the chosen plan', async () => {
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({
        url: 'https://checkout.stripe.com/plan',
      });
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.upgrade_now'),
        }),
      );

      await waitFor(() =>
        expect(location.href).toBe('https://checkout.stripe.com/plan'),
      );
      expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalledWith(
        'plan-1',
        'MONTHLY',
        { withdrawalConsent: true },
      );
    });

    it("says under each price that it includes taxes, never one country's VAT", async () => {
      const { i18n } = renderPlans();
      const buttons = await screen.findAllByRole('button', {
        name: i18n!.t('creator.plans.upgrade_now'),
      });

      expect(screen.getAllByText('Taxes included')).toHaveLength(
        buttons.length,
      );
      expect(screen.queryByText(/VAT included/)).not.toBeInTheDocument();
    });

    it('says the same in Spanish, never "IVA incluido"', async () => {
      renderWithProviders(<CreatorPlansTab onToast={onToast} />, {
        lng: 'es',
      });

      expect(
        (await screen.findAllByText('Impuestos incluidos')).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByText(/IVA incluido/)).not.toBeInTheDocument();
    });

    it('explains a failed checkout in the app language', async () => {
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockRejectedValue(
        serverError('Plan is not available'),
      );
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.upgrade_now'),
        }),
      );

      await waitFor(() =>
        expect(onToast).toHaveBeenCalledWith(
          i18n!.t('creator.plans.error_checkout'),
          'error',
        ),
      );
      expect(onToast).not.toHaveBeenCalledWith(
        'Plan is not available',
        'error',
      );
    });

    it('offers to verify the identity when the checkout is refused for it', async () => {
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockRejectedValue(
        serverError(
          'Debes verificar tu identidad primero para poder comprar o cobrar.',
          403,
        ),
      );
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.upgrade_now'),
        }),
      );

      await waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          expect.any(Function),
          expect.anything(),
        ),
      );
      expect(onToast).not.toHaveBeenCalled();
      expect(i18n!.t('pricingPage.verify_button')).toBeTruthy();
    });

    it('says that the age has to be shown when the checkout is refused for it', async () => {
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockRejectedValue({
        status: 403,
        data: { errorCode: 'PAYER_AGE_PROOF_REQUIRED' },
      });
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.upgrade_now'),
        }),
      );

      await waitFor(() => expect(toast).toHaveBeenCalled());
      const notice = vi.mocked(toast).mock.lastCall?.[0] as unknown as (item: {
        id: string;
      }) => ReactElement;
      render(notice({ id: 'notice' }));
      expect(
        screen.getByText(i18n!.t('errors.codes.PAYER_AGE_PROOF_REQUIRED')),
      ).toBeInTheDocument();
    });

    it('asks a free account to pick a plan instead of opening the billing portal', async () => {
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.manage_subscription'),
        }),
      );

      expect(onToast).toHaveBeenCalledWith(
        i18n!.t('creator.plans.select_plan_start'),
        'success',
      );
      expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
    });

    it('marks the subscribed plan as active and manages it in Settings → Subscription', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
        hasActiveSubscription: true,
        subscription: { planName: 'Plus' },
      });
      const { i18n } = renderPlans();

      expect(
        await screen.findByText(i18n!.t('creator.plans.active')),
      ).toBeInTheDocument();
      // The plan's card and the current-plan line both name it.
      expect(
        screen.getAllByText(
          i18n!.t('creator.plans.current_plan', {
            plan: 'Plus',
          }),
        ),
      ).toHaveLength(2);
      expect(
        screen.queryByRole('button', {
          name: i18n!.t('creator.plans.upgrade_now'),
        }),
      ).not.toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('creator.plans.manage_subscription'),
        }),
      );

      // Managed, cancelled or withdrawn from in the app, never in the
      // provider's portal.
      expect(navigate).toHaveBeenCalledWith('/accounts/billing');
      expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
      expect(location.href).toBe('/');
    });

    it('sends a plan given by level to Settings → Subscription too, never to the portal', async () => {
      auth.verificationLevel = 'ELITE';
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.manage_subscription'),
        }),
      );

      expect(navigate).toHaveBeenCalledWith('/accounts/billing');
      expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
    });

    // The verified badge given by staff is not Plus: it can still be bought.
    it.each([
      ['VERIFIED', null],
      ['ELITE', 'Creator'],
      ['BUSINESS', 'Business'],
    ])(
      'of the plans, marks as active for a %s account given by staff: %s',
      async (level, planName) => {
        auth.verificationLevel = level;
        auth.accountType = level === 'BUSINESS' ? 'BUSINESS' : 'CREATOR';
        vi.mocked(paymentsApi.getPlans).mockResolvedValue([
          plan('Plus', 'p1', 399),
          plan('Creator', 'p2', 1499),
          plan('Business', 'p3', 4999),
          { ...plan('Studio', 'p4', 2999), interval: 'year' },
        ] as never);
        const { i18n } = renderPlans();

        await screen.findByRole('heading', { name: 'Plus' });
        const active = screen.queryAllByText(i18n!.t('creator.plans.active'));
        expect(
          active.map(
            (mark) =>
              mark.closest('.rounded-xl')?.querySelector('h4')?.textContent,
          ),
        ).toEqual(planName ? [planName] : []);
        expect(
          screen.getAllByRole('button', {
            name: i18n!.t('creator.plans.upgrade_now'),
          }),
        ).toHaveLength(
          // The plan for the other type of Profile is not offered.
          planName ? 2 : 3,
        );
        expect(
          screen.getByText(
            i18n!.t('creator.plans.current_plan', { plan: level }),
          ),
        ).toBeInTheDocument();
        expect(
          screen.getByText(i18n!.t('creator.plans.per_year')),
        ).toBeInTheDocument();
      },
    );

    it('stays on the page when the checkout answers with no address', async () => {
      auth.verificationLevel = 'ELITE';
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({});
      const { i18n } = renderPlans();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('creator.plans.upgrade_now'),
        }),
      );
      await waitFor(() =>
        expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalled(),
      );

      expect(location.href).toBe('/');
      expect(onToast).not.toHaveBeenCalled();
    });
  });
});
