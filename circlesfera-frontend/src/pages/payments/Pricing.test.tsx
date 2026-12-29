import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { toast } from 'react-hot-toast';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { helpCentreApi } from '../../services/helpCentre.service';
import { paymentsApi } from '../../services/payments.service';
import { usersApi } from '../../services/users.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import Pricing from './Pricing';

const sells = vi.hoisted(() => ({ value: true }));
vi.mock('../../utils/sellsInApp', () => ({ sellsInApp: () => sells.value }));

// A test can hold the consent dialog open: what it would run waits in
// `pending` until the test gives the consent.
const consentDialog = vi.hoisted(() => ({
  open: false,
  pending: null as null | ((given: { withdrawalConsent: true }) => void),
}));
vi.mock('../../components/payments/WithdrawalConsent', async () => {
  const given = (
    await import('../../test/withdrawalConsentGiven')
  ).withdrawalConsentGiven();
  return {
    useWithdrawalConsent: () => {
      const consent = given.useWithdrawalConsent();
      return {
        ...consent,
        ask: (run: (given: { withdrawalConsent: true }) => void) => {
          if (consentDialog.open) consentDialog.pending = run;
          else consent.ask(run);
        },
      };
    },
  };
});

vi.mock('../../services/payments.service', () => ({
  paymentsApi: {
    getPlans: vi.fn(),
    getBillingStatus: vi.fn(),
    getBillingPortalUrl: vi.fn(),
    createSubscriptionCheckout: vi.fn(),
    previewPlanChange: vi.fn(),
  },
}));
vi.mock('../../services/helpCentre.service', () => ({
  helpCentreApi: { article: vi.fn() },
}));
vi.mock('../../services/users.service', () => ({
  usersApi: { syncIdentitySession: vi.fn(), createIdentitySession: vi.fn() },
}));
vi.mock('react-hot-toast', () => {
  const t = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast: t, default: t };
});
const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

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
const plan = (
  name: string,
  id: string,
  priceCents: number,
  yearlyPriceCents = 0,
) => ({
  id,
  name,
  currency: 'EUR',
  priceCents,
  yearlyPriceCents,
  features: [],
  ...KIND[name],
});
const registration = vi.hoisted(() => ({ open: true }));
vi.mock('../../hooks/useRegistrationOpen', () => ({
  useRegistrationOpen: () => registration.open,
}));
const PLANS = [
  plan('Plus', 'p-plus', 399, 3990),
  plan('Creator', 'p-creator', 1499, 14990),
  plan('Business', 'p-business', 4999),
];

const originalLocation = window.location;
const location = { href: '/' };

describe('Pricing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registration.open = true;
    location.href = '/';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: location,
    });
    vi.mocked(paymentsApi.getPlans).mockResolvedValue(PLANS);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
    });
    vi.mocked(usersApi.syncIdentitySession).mockResolvedValue({
      status: 'none',
    });
    vi.mocked(helpCentreApi.article).mockRejectedValue(new Error('down'));
    useAuthStore.setState({
      isAuthenticated: true,
      profile: {
        id: 'p1',
        identityVerifiedAt: '2026-01-01',
        verificationLevel: 'NONE',
        // A creator profile: Plus and Creator are for it.
        accountType: 'CREATOR',
      } as never,
    });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('describes each plan with its own text, not the generic one', async () => {
    renderWithProviders(<Pricing />);

    expect(await screen.findByText('For any profile.')).toBeInTheDocument();
    expect(screen.getByText('For creator profiles.')).toBeInTheDocument();
    expect(screen.getByText('For Business profiles.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Choose Plus' }),
    ).toBeInTheDocument();
  });

  it('in the apps shows the plans with nothing to buy', async () => {
    sells.value = false;
    const { i18n } = renderWithProviders(<Pricing />);

    expect(await screen.findByText('Plus')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Choose Plus',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText(i18n!.t('pricingPage.not_in_app')).length,
    ).toBeGreaterThan(0);
    sells.value = true;
  });

  it('answers the questions asked before paying with their articles of the help centre, in its own order', async () => {
    const titles: Record<string, string> = {
      'what-plans-unlock': 'What do the plans unlock?',
      'is-circlesfera-free': 'Is CircleSfera free?',
    };
    // Each article is asked for by its address, so it shows however many
    // others the help centre holds. One of the three is not published.
    vi.mocked(helpCentreApi.article).mockImplementation(((slug: string) =>
      titles[slug]
        ? Promise.resolve({
            data: { slug, topic: 'PAYMENTS', title: titles[slug] },
          })
        : Promise.reject(new Error('not found'))) as never);
    const { i18n } = renderWithProviders(<Pricing />);

    const free = await screen.findByRole('link', {
      name: 'Is CircleSfera free?',
    });
    const plans = screen.getByRole('link', {
      name: 'What do the plans unlock?',
    });
    expect(free).toHaveAttribute('href', '/help/is-circlesfera-free');
    expect(
      free.compareDocumentPosition(plans) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      vi.mocked(helpCentreApi.article).mock.calls.map(([slug]) => slug),
    ).toEqual([
      'is-circlesfera-free',
      'what-plans-unlock',
      'identity-verification',
    ]);
    expect(
      screen.getByRole('link', { name: i18n!.t('pricingPage.all_questions') }),
    ).toHaveAttribute('href', '/help');
  });

  it('keeps the way to all the questions when the help centre does not answer', async () => {
    const { i18n } = renderWithProviders(<Pricing />);

    expect(
      await screen.findByRole('link', {
        name: i18n!.t('pricingPage.all_questions'),
      }),
    ).toHaveAttribute('href', '/help');
    expect(
      screen.queryByRole('link', { name: /free/i }),
    ).not.toBeInTheDocument();
  });

  describe('each plan is for one type of profile', () => {
    const asProfile = (accountType: string) =>
      useAuthStore.setState({
        isAuthenticated: true,
        profile: {
          id: 'p1',
          identityVerifiedAt: '2026-01-01',
          verificationLevel: 'NONE',
          accountType,
        } as never,
      });
    const button = (name: string) =>
      screen.getByRole('button', { name: `Choose ${name}` });

    it('a personal profile can choose Plus; the other two say which profile they are for', async () => {
      asProfile('PERSONAL');
      const { i18n } = renderWithProviders(<Pricing />);
      const t = i18n!.t.bind(i18n);
      await screen.findByText('Plus');

      expect(button('Plus')).toBeEnabled();
      expect(button('Creator')).toBeDisabled();
      expect(button('Business')).toBeDisabled();
      expect(button('Creator')).toHaveAccessibleDescription(
        t('pricingPage.for_profile.CREATOR'),
      );
      expect(
        screen.getByText(t('pricingPage.for_profile.BUSINESS')),
      ).toBeVisible();
    });

    it('a creator profile can choose Creator, not Business', async () => {
      asProfile('CREATOR');
      const { i18n } = renderWithProviders(<Pricing />);
      const t = i18n!.t.bind(i18n);
      await screen.findByText('Plus');

      expect(button('Creator')).toBeEnabled();
      expect(button('Business')).toBeDisabled();
      expect(
        screen.queryByText(t('pricingPage.for_profile.CREATOR')),
      ).not.toBeInTheDocument();
    });

    it('a visitor sees every plan as available', async () => {
      useAuthStore.setState({ isAuthenticated: false, profile: null });
      renderWithProviders(<Pricing />);
      await screen.findByText('Plus');

      for (const name of ['Plus', 'Creator', 'Business']) {
        expect(button(name)).toBeEnabled();
      }
    });
  });

  it('sends a visitor to sign up instead of checkout', async () => {
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    renderWithProviders(<Pricing />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Choose Plus',
      }),
    );

    expect(navigate).toHaveBeenCalledWith('/accounts/signup');
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('while no account can be created, a visitor sees the prices and one way to the Waitlist, with nothing to buy', async () => {
    registration.open = false;
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    const { i18n } = renderWithProviders(<Pricing />);

    expect(await screen.findByText('Plus')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Choose Plus',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('pricingPage.waiting')),
    ).toBeInTheDocument();
  });

  it('says in one line what a plan already has from the one before it', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      { ...plan('Plus', 'p-plus', 399), features: ['verified_badge'] },
      {
        ...plan('Creator', 'p-creator', 1499),
        features: ['verified_badge', 'priority_support'],
      },
    ]);
    const { i18n } = renderWithProviders(<Pricing />);

    expect(
      await screen.findByText(
        i18n!.t('pricingPage.everything_in', { plan: 'Plus' }),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(i18n!.t('pricingPage.features.verified_badge')),
    ).toHaveLength(1);
    expect(
      screen.getByText(i18n!.t('pricingPage.features.priority_support')),
    ).toBeInTheDocument();
  });

  describe('Edits Studio Pro, the add-on', () => {
    beforeEach(() => {
      vi.mocked(paymentsApi.getPlans).mockResolvedValue([
        ...PLANS,
        {
          ...plan('Edits Studio Pro', 'p-studio', 799),
          features: ['studio_pro'],
        },
      ]);
    });

    it('without a yearly price, is shown apart from the plans and bought by the month whatever the cycle shown, saying so', async () => {
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({
        url: 'https://checkout.stripe.com/c/2',
      });
      const { i18n } = renderWithProviders(<Pricing />);

      const addOn = await screen.findByTestId('pricing-add-on');
      expect(addOn).toHaveTextContent('Edits Studio Pro');
      for (const point of ['export_4k', 'curves', 'effects', 'transitions']) {
        expect(addOn).toHaveTextContent(
          i18n!.t(`pricingPage.add_on.points.${point}`),
        );
      }
      expect(
        screen.queryByTestId('pricing-add-on-monthly-only'),
      ).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('pricingPage.billing_yearly'),
        }),
      );
      expect(addOn).toHaveTextContent('€7.99/month');
      expect(
        screen.getByTestId('pricing-add-on-monthly-only'),
      ).toHaveTextContent('Monthly only for now');
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('pricingPage.add_on.button'),
        }),
      );
      await waitFor(() =>
        expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalledWith(
          'p-studio',
          'MONTHLY',
          { withdrawalConsent: true },
        ),
      );
    });

    it('with a yearly price, follows the cycle chosen: its price, its saving and its checkout', async () => {
      vi.mocked(paymentsApi.getPlans).mockResolvedValue([
        ...PLANS,
        {
          ...plan('Edits Studio Pro', 'p-studio', 799, 7990),
          features: ['studio_pro'],
        },
      ]);
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({
        url: 'https://checkout.stripe.com/c/2',
      });
      const { i18n } = renderWithProviders(<Pricing />);
      const addOn = await screen.findByTestId('pricing-add-on');
      const buy = () =>
        fireEvent.click(
          within(addOn).getByRole('button', {
            name: i18n!.t('pricingPage.add_on.button'),
          }),
        );

      expect(addOn).toHaveTextContent('€7.99/month');
      buy();
      await waitFor(() =>
        expect(paymentsApi.createSubscriptionCheckout).toHaveBeenLastCalledWith(
          'p-studio',
          'MONTHLY',
          { withdrawalConsent: true },
        ),
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('pricingPage.billing_yearly'),
        }),
      );
      // 79.90 a year against 7.99 a month is 17 % less.
      expect(addOn).toHaveTextContent('€79.90/year');
      expect(addOn).toHaveTextContent('Save 17%');
      expect(
        screen.queryByTestId('pricing-add-on-monthly-only'),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(
          within(addOn).getByRole('button', {
            name: i18n!.t('pricingPage.add_on.button'),
          }),
        ).toBeEnabled(),
      );
      buy();
      await waitFor(() =>
        expect(paymentsApi.createSubscriptionCheckout).toHaveBeenLastCalledWith(
          'p-studio',
          'YEARLY',
          { withdrawalConsent: true },
        ),
      );
    });

    it('says its yearly price in Spanish', async () => {
      vi.mocked(paymentsApi.getPlans).mockResolvedValue([
        ...PLANS,
        plan('Edits Studio Pro', 'p-studio', 799, 7990),
      ]);
      renderWithProviders(<Pricing />, { lng: 'es' });
      const addOn = await screen.findByTestId('pricing-add-on');

      fireEvent.click(screen.getByRole('button', { name: 'Anual' }));
      expect(addOn).toHaveTextContent(/79,90\s€\/año/);
      expect(addOn).toHaveTextContent('Ahorra 17%');
    });

    it('held, says before paying that a plan including it ends it and refunds its unused part, on those plans only', async () => {
      vi.mocked(paymentsApi.getPlans).mockResolvedValue([
        { ...plan('Plus', 'p-plus', 399), features: ['verified_badge'] },
        {
          ...plan('Creator', 'p-creator', 1499),
          features: ['verified_badge', 'studio_pro'],
        },
        {
          ...plan('Business', 'p-business', 4999),
          features: ['verified_badge', 'studio_pro'],
        },
        {
          ...plan('Edits Studio Pro', 'p-studio', 799),
          features: ['studio_pro'],
        },
      ]);
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
        hasActiveSubscription: false,
        subscription: null,
        studioPro: {
          includedInPlan: false,
          subscription: { status: 'ACTIVE' },
        },
      });
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({
        url: 'https://checkout.stripe.com/c/3',
      });
      renderWithProviders(<Pricing />);
      const said =
        "Includes Edits Studio Pro: when you choose it, your Edits Studio Pro add-on ends and we refund the part you haven't used.";

      const elite = await screen.findByRole('button', {
        name: 'Choose Creator',
      });
      await waitFor(() => expect(elite).toHaveAccessibleDescription(said));
      // Business is for business profiles, not this creator one; Plus
      // does not include it.
      expect(screen.getAllByText(said)).toHaveLength(1);

      // Bought like any plan: the server ends the add-on once it is paid.
      fireEvent.click(elite);
      await waitFor(() =>
        expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalledWith(
          'p-creator',
          'MONTHLY',
          { withdrawalConsent: true },
        ),
      );
    });

    it('not held, says nothing of it on the plans that include it', async () => {
      vi.mocked(paymentsApi.getPlans).mockResolvedValue([
        {
          ...plan('Creator', 'p-creator', 1499),
          features: ['verified_badge', 'studio_pro'],
        },
        {
          ...plan('Edits Studio Pro', 'p-studio', 799),
          features: ['studio_pro'],
        },
      ]);
      const { i18n } = renderWithProviders(<Pricing />);
      await screen.findByTestId('pricing-add-on');

      expect(
        screen.queryByText(i18n!.t('pricingPage.add_on.ends_with_plan')),
      ).not.toBeInTheDocument();
    });

    it('is not sold to a Profile whose plan includes it', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
        hasActiveSubscription: true,
        subscription: { planName: 'Creator', status: 'ACTIVE' },
        studioPro: { includedInPlan: true, subscription: null },
      });
      const { i18n } = renderWithProviders(<Pricing />);

      expect(
        await screen.findByTestId('pricing-add-on-included'),
      ).toHaveTextContent(i18n!.t('pricingPage.add_on.included'));
      expect(
        screen.queryByRole('button', {
          name: i18n!.t('pricingPage.add_on.button'),
        }),
      ).not.toBeInTheDocument();
    });

    it('held beside a plan, is managed in Settings → Subscription instead of a second checkout, never in the portal', async () => {
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
        hasActiveSubscription: true,
        subscription: { planName: 'Plus', status: 'ACTIVE' },
        studioPro: {
          includedInPlan: false,
          subscription: { status: 'ACTIVE' },
        },
      });
      const { i18n } = renderWithProviders(<Pricing />);
      const addOn = await screen.findByTestId('pricing-add-on');
      await waitFor(() =>
        expect(addOn).toHaveTextContent(i18n!.t('pricingPage.current_plan')),
      );

      fireEvent.click(
        within(addOn).getByRole('button', {
          name: i18n!.t('pricingPage.manage_subscription'),
        }),
      );
      expect(navigate).toHaveBeenCalledWith('/accounts/billing');
      expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
      expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
      expect(location.href).toBe('/');
    });
  });

  it('opens the monthly or yearly checkout for the chosen plan', async () => {
    vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({
      url: 'https://checkout.stripe.com/c/1',
    });
    const { i18n } = renderWithProviders(<Pricing />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Choose Plus',
      }),
    );
    await waitFor(() =>
      expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalledWith(
        'p-plus',
        'MONTHLY',
        { withdrawalConsent: true },
      ),
    );
    await waitFor(() =>
      expect(location.href).toBe('https://checkout.stripe.com/c/1'),
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('pricingPage.billing_yearly'),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose Creator' }));
    await waitFor(() =>
      expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalledWith(
        'p-creator',
        'YEARLY',
        { withdrawalConsent: true },
      ),
    );
  });

  it('a plan found held while the consent dialog is open is managed in Settings → Subscription, not bought again', async () => {
    let answerStatus: (status: unknown) => void = () => {};
    vi.mocked(paymentsApi.getBillingStatus).mockReturnValue(
      new Promise((resolve) => {
        answerStatus = resolve;
      }) as ReturnType<typeof paymentsApi.getBillingStatus>,
    );
    consentDialog.open = true;
    onTestFinished(() => {
      consentDialog.open = false;
      consentDialog.pending = null;
    });
    const { i18n } = renderWithProviders(<Pricing />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Choose Plus',
      }),
    );
    expect(consentDialog.pending).not.toBeNull();
    // The billing status arrives while the dialog is still open.
    answerStatus({
      hasActiveSubscription: true,
      subscription: { planName: 'Plus', status: 'ACTIVE' },
    });
    expect(
      await screen.findByText(i18n!.t('pricingPage.current_plan')),
    ).toBeInTheDocument();
    act(() => consentDialog.pending?.({ withdrawalConsent: true }));

    expect(navigate).toHaveBeenCalledWith('/accounts/billing');
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('a subscriber to a plan manages it in Settings → Subscription instead of paying again, never in the portal', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planName: 'Plus', status: 'ACTIVE' },
    });
    const { i18n } = renderWithProviders(<Pricing />);

    expect(
      await screen.findByText(i18n!.t('pricingPage.current_plan')),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('pricingPage.manage_subscription'),
      }),
    );

    expect(navigate).toHaveBeenCalledWith('/accounts/billing');
    expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('with a plan held, offers no other, and says when it can be chosen', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: { planName: 'Plus', status: 'ACTIVE' },
    });
    renderWithProviders(<Pricing />);

    // Business is for another type of profile, which is said instead.
    const said = await screen.findByText(/This profile already has Plus\./);
    expect(said.closest('article')).toHaveTextContent('Creator');
    expect(
      within(said).getByRole('link', { name: 'Settings' }),
    ).toHaveAttribute('href', '/accounts/billing');
    expect(screen.queryByRole('button', { name: 'Choose Creator' })).toBeNull();
  });

  it('with a plan cancelled and still running, says the others wait for its end', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planName: 'Plus',
        status: 'ACTIVE',
        cancelAtPeriodEnd: true,
      },
    });
    renderWithProviders(<Pricing />);
    expect(
      await screen.findByText(
        /This profile has Plus until the period paid ends\. After that you can choose this plan, or resume yours first/,
      ),
    ).toBeInTheDocument();
  });

  it('with a plan that can be changed, offers to change it for the others of this type of profile, asking first', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planId: 'p-plus',
        planName: 'Plus',
        status: 'ACTIVE',
        billingInterval: 'month',
        changeable: true,
      },
    });
    vi.mocked(paymentsApi.previewPlanChange).mockReturnValue(
      new Promise(() => {}),
    );
    renderWithProviders(<Pricing />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change to Creator' }),
    );
    expect(
      screen.getByRole('dialog', { name: 'Change to Creator?' }),
    ).toBeInTheDocument();
    expect(paymentsApi.previewPlanChange).toHaveBeenCalledWith('p-creator');
    expect(
      screen.queryByRole('button', { name: 'Change to Business' }),
    ).toBeNull();
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('with another plan coming at the renewal, says which', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: true,
      subscription: {
        planId: 'p-creator',
        planName: 'Creator',
        status: 'ACTIVE',
        changeable: false,
        nextPlan: { id: 'p-plus', name: 'Plus', priceCents: 399 },
      },
    });
    renderWithProviders(<Pricing />);
    expect(
      await screen.findByText(
        /This profile moves from Creator to Plus at the next renewal/,
      ),
    ).toBeInTheDocument();
  });

  it('a plan left unpaid is managed, and no other is offered', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      hasActiveSubscription: false,
      subscription: { planName: 'Plus', status: 'UNPAID' },
    });
    renderWithProviders(<Pricing />);
    expect(await screen.findByText('Your plan')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose Creator' })).toBeNull();
  });

  it('another plan found held while the consent dialog is open is not charged beside it', async () => {
    let answerStatus: (status: unknown) => void = () => {};
    vi.mocked(paymentsApi.getBillingStatus).mockReturnValue(
      new Promise((resolve) => {
        answerStatus = resolve;
      }) as ReturnType<typeof paymentsApi.getBillingStatus>,
    );
    consentDialog.open = true;
    onTestFinished(() => {
      consentDialog.open = false;
      consentDialog.pending = null;
    });
    renderWithProviders(<Pricing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Plus' }));
    answerStatus({
      hasActiveSubscription: true,
      subscription: { planName: 'Creator', status: 'ACTIVE' },
    });
    await screen.findByText('Your plan');
    act(() => consentDialog.pending?.({ withdrawalConsent: true }));

    expect(navigate).toHaveBeenCalledWith('/accounts/billing');
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  describe('a verified badge that is not of Plus', () => {
    const verified = () =>
      useAuthStore.setState({
        profile: {
          id: 'p1',
          identityVerifiedAt: '2026-01-01',
          verificationLevel: 'VERIFIED',
          accountType: 'PERSONAL',
        } as never,
      });

    it('given by staff, leaves Plus to be bought', async () => {
      verified();
      vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({
        url: 'https://checkout.stripe.com/c/4',
      });
      renderWithProviders(<Pricing />);

      fireEvent.click(
        await screen.findByRole('button', { name: 'Choose Plus' }),
      );
      await waitFor(() =>
        expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalledWith(
          'p-plus',
          'MONTHLY',
          { withdrawalConsent: true },
        ),
      );
      expect(screen.queryByText('Your plan')).not.toBeInTheDocument();
    });

    it('of a plan no longer sold, marks none of those on sale as the one held', async () => {
      verified();
      vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
        hasActiveSubscription: true,
        subscription: { planName: 'Verified', status: 'ACTIVE' },
      });
      renderWithProviders(<Pricing />);

      // One plan at a time: none on sale is offered beside it.
      expect(
        await screen.findByText(/This profile already has Verified\./),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Choose Plus' })).toBeNull();
      expect(screen.queryByText('Your plan')).not.toBeInTheDocument();
    });
  });

  it.each([
    ['PERSONAL', 'Plus'],
    ['CREATOR', 'Creator'],
    ['BUSINESS', 'Business'],
    [null, 'Plus'],
  ])(
    'recommends to a %s profile (none, a visitor) the plan %s, and only that one',
    async (accountType, name) => {
      useAuthStore.setState({
        isAuthenticated: accountType !== null,
        profile: accountType
          ? ({
              id: 'p1',
              identityVerifiedAt: '2026-01-01',
              verificationLevel: 'NONE',
              accountType,
            } as never)
          : null,
      });
      renderWithProviders(<Pricing />);

      const badge = await screen.findByText('Recommended');
      expect(
        within(badge.closest('article') as HTMLElement).getByRole('heading', {
          name,
        }),
      ).toBeInTheDocument();
    },
  );

  it('reports a failed checkout', async () => {
    vi.mocked(paymentsApi.createSubscriptionCheckout).mockRejectedValue(
      Object.assign(new Error('x'), { status: 400, data: {} }),
    );
    renderWithProviders(<Pricing />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Choose Creator',
      }),
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(location.href).toBe('/');
  });

  it('shows an error with a retry when the plans cannot be loaded', async () => {
    vi.mocked(paymentsApi.getPlans)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(PLANS);
    const { i18n } = renderWithProviders(<Pricing />);

    expect(
      await screen.findByText(i18n!.t('pricingPage.load_error_title')),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(i18n!.t('pricingPage.checkout_error')),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('common.try_again') }),
    );

    expect(await screen.findByText('Plus')).toBeInTheDocument();
  });

  it('writes the prices as currency in the app language and in the plan currency', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Plus', 'p-plus', 399),
      { ...plan('Business', 'p-business', 4999), currency: 'USD' },
    ]);
    renderWithProviders(<Pricing />, { lng: 'es' });

    expect(await screen.findByText(/^3,99\s€$/)).toBeInTheDocument();
    expect(screen.getByText(/^49,99\sUS\$$/)).toBeInTheDocument();
  });

  it('shows the yearly price with its saving and keeps a plan without yearly price from being bought yearly', async () => {
    const { i18n } = renderWithProviders(<Pricing />);
    await screen.findByText('Plus');

    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('pricingPage.billing_yearly'),
      }),
    );

    expect(screen.getByText('€39.90')).toBeInTheDocument();
    // 39.90 a year against 3.99 a month is 17 % less.
    expect(
      screen.getAllByText(i18n!.t('pricingPage.save_percent', { percent: 17 }))
        .length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole('button', {
        name: 'Choose Business',
      }),
    ).toBeDisabled();

    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('pricingPage.billing_monthly'),
      }),
    );
    expect(screen.getByText('€3.99')).toBeInTheDocument();
  });

  it("says under every price, the add-on's included, that taxes are inside it, and how they are shown", async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      ...PLANS,
      plan('Edits Studio Pro', 'p-studio', 799),
    ]);
    renderWithProviders(<Pricing />);
    await screen.findByTestId('pricing-add-on');

    // Three plans and the add-on: an article each.
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.getAllByText('Taxes included')).toHaveLength(4);
    expect(screen.getByTestId('pricing-final-price')).toHaveTextContent(
      "Final price in euros. If your country has taxes, they are already in the price; you'll see the breakdown when you pay and on the invoice.",
    );
    // Sold worldwide: no price names one country's VAT.
    expect(screen.queryByText(/VAT included/)).not.toBeInTheDocument();
  });

  it('says so in Spanish too, never "IVA incluido"', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      ...PLANS,
      plan('Edits Studio Pro', 'p-studio', 799),
    ]);
    renderWithProviders(<Pricing />, { lng: 'es' });
    await screen.findByTestId('pricing-add-on');

    expect(screen.getAllByText('Impuestos incluidos')).toHaveLength(4);
    expect(screen.getByTestId('pricing-final-price')).toHaveTextContent(
      'Precio final en euros. Si en tu país hay impuestos, ya están dentro del precio; verás el desglose al pagar y en la factura.',
    );
    expect(screen.queryByText(/IVA incluido/)).not.toBeInTheDocument();
  });

  it('hides the billing cycle choice when no plan has a yearly price', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      plan('Plus', 'p-plus', 399),
    ]);
    const { i18n } = renderWithProviders(<Pricing />);
    await screen.findByText('Plus');

    expect(
      screen.queryByRole('button', {
        name: i18n!.t('pricingPage.billing_yearly'),
      }),
    ).not.toBeInTheDocument();
  });

  it('marks the plan that matches the verification level as the current one', async () => {
    useAuthStore.setState({
      isAuthenticated: true,
      profile: {
        id: 'p1',
        identityVerifiedAt: '2026-01-01',
        verificationLevel: 'ELITE',
      } as never,
    });
    const { i18n } = renderWithProviders(<Pricing />);

    expect(
      await screen.findByText(i18n!.t('pricingPage.current_plan')),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('pricingPage.manage_subscription'),
      }),
    );

    expect(navigate).toHaveBeenCalledWith('/accounts/billing');
    expect(paymentsApi.getBillingPortalUrl).not.toHaveBeenCalled();
    expect(paymentsApi.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('compares a plan with the largest one it includes, and lists only what it adds', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      { ...plan('Plus', 'p-p', 399), features: ['verified_badge'] },
      {
        ...plan('Creator', 'p-c', 1499),
        features: ['verified_badge', 'priority_support'],
      },
      {
        ...plan('Business', 'p-b', 4999),
        features: ['verified_badge', 'priority_support', 'studio_pro'],
      },
    ]);
    const { i18n } = renderWithProviders(<Pricing />);

    expect(await screen.findByText('Business')).toBeInTheDocument();
    for (const included of ['Plus', 'Creator']) {
      expect(
        screen.getByText(
          i18n!.t('pricingPage.everything_in', { plan: included }),
        ),
      ).toBeInTheDocument();
    }
    // Said once each, by the plan that brings it.
    for (const feature of ['verified_badge', 'priority_support']) {
      expect(
        screen.getAllByText(i18n!.t(`pricingPage.features.${feature}`)),
      ).toHaveLength(1);
    }
  });

  it('gives an unknown plan a generic text and button, and lists its features', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      {
        ...plan('Studio', 'p-studio', 2999),
        features: ['priority_support', 'early_access'],
      },
      {
        ...plan('Team', 'p-team', 5999),
        description: 'For teams',
        interval: 'quarter',
      },
    ]);
    const { i18n } = renderWithProviders(<Pricing />);

    expect(await screen.findByText('Studio')).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('pricingPage.default_description')),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: i18n!.t('pricingPage.default_button', { plan: 'Studio' }),
      }),
    ).toBeInTheDocument();
    // A feature the app has a text for, and one it does not have yet.
    expect(
      screen.getByText(i18n!.t('pricingPage.features.priority_support')),
    ).toBeInTheDocument();
    expect(screen.getByText('early access')).toBeInTheDocument();
    expect(screen.getByText('For teams')).toBeInTheDocument();
    expect(screen.getByText('/quarter')).toBeInTheDocument();
  });

  it('describes a known plan and its features in the app language, not in the stored one', async () => {
    // The live plans store their description in Spanish.
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([
      {
        ...plan('Plus', 'p-plus', 399),
        description:
          'Insignia de verificación, Analíticas avanzadas y Soporte prioritario.',
        features: ['verified_badge', 'advanced_analytics'],
      },
    ]);
    const english = renderWithProviders(<Pricing />);

    expect(
      await screen.findByText(english.i18n!.t('pricingPage.desc_plus')),
    ).toBeInTheDocument();
    expect(screen.getByText('Verification badge')).toBeInTheDocument();
    expect(
      screen.queryByText(/Insignia de verificación/),
    ).not.toBeInTheDocument();
    english.unmount();

    renderWithProviders(<Pricing />, { lng: 'es' });
    expect(
      await screen.findByText('Insignia de verificación'),
    ).toBeInTheDocument();
    expect(screen.getByText('Analíticas avanzadas')).toBeInTheDocument();
  });

  it('says so when there are no plans', async () => {
    vi.mocked(paymentsApi.getPlans).mockResolvedValue([]);
    const { i18n } = renderWithProviders(<Pricing />);

    await waitFor(() =>
      expect(screen.getAllByText(i18n!.t('pricingPage.subtitle')).length).toBe(
        2,
      ),
    );
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });

  it('stays on the page when the checkout answers with no address', async () => {
    vi.mocked(paymentsApi.createSubscriptionCheckout).mockResolvedValue({});
    renderWithProviders(<Pricing />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Choose Creator',
      }),
    );

    await waitFor(() =>
      expect(paymentsApi.createSubscriptionCheckout).toHaveBeenCalled(),
    );
    expect(location.href).toBe('/');
  });

  describe('identity verification', () => {
    const unverified = () =>
      useAuthStore.setState({
        isAuthenticated: true,
        profile: { id: 'p1', verificationLevel: 'NONE' } as never,
      });

    it('checks a pending verification on arrival and says when it went through', async () => {
      unverified();
      vi.mocked(usersApi.syncIdentitySession).mockResolvedValue({
        status: 'verified',
      });
      const { i18n } = renderWithProviders(<Pricing />);

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          i18n!.t('pricingPage.identity_verified'),
        ),
      );
    });

    it('does not check again for a verified account, and tolerates a failed check', async () => {
      const first = renderWithProviders(<Pricing />);
      await screen.findByText('Plus');
      expect(usersApi.syncIdentitySession).not.toHaveBeenCalled();
      first.unmount();

      unverified();
      vi.mocked(usersApi.syncIdentitySession).mockRejectedValue(
        new Error('down'),
      );
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => logged.mockRestore());
      renderWithProviders(<Pricing />);

      expect(await screen.findByText('Plus')).toBeInTheDocument();
      expect(usersApi.syncIdentitySession).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(logged).toHaveBeenCalledWith(
          'Failed to sync identity session:',
          new Error('down'),
        ),
      );
      expect(toast.success).not.toHaveBeenCalled();
    });

    // The server refuses the checkout with this text until the identity is
    // verified (IdentityVerifiedGuard).
    const refuseForIdentity = () =>
      vi
        .mocked(paymentsApi.createSubscriptionCheckout)
        .mockRejectedValue(
          Object.assign(
            new Error(
              'Debes verificar tu identidad primero para poder comprar o cobrar.',
            ),
            { status: 403, data: {} },
          ),
        );

    async function openVerificationNotice(i18n: {
      t: (key: string) => string;
    }) {
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Choose Plus',
        }),
      );
      await waitFor(() => expect(toast).toHaveBeenCalled());
      const renderNotice = vi.mocked(toast).mock
        .calls[0][0] as unknown as (item: { id: string }) => ReactElement;
      render(renderNotice({ id: 'toast-1' }));
      return screen.getByRole('button', {
        name: i18n.t('pricingPage.verify_button'),
      });
    }

    it('offers to verify the identity when the checkout needs it, and opens the verification', async () => {
      refuseForIdentity();
      vi.mocked(usersApi.createIdentitySession).mockResolvedValue({
        url: 'https://verify.stripe.com/start',
      });
      const { i18n } = renderWithProviders(<Pricing />);

      const verify = await openVerificationNotice(i18n!);
      expect(
        screen.getByText(i18n!.t('pricingPage.verification_required_title')),
      ).toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
      fireEvent.click(verify);

      await waitFor(() =>
        expect(location.href).toBe('https://verify.stripe.com/start'),
      );
      expect(toast.dismiss).toHaveBeenCalledWith('toast-1');
      expect(usersApi.createIdentitySession).toHaveBeenCalledWith('/');
    });

    it('says so when the verification cannot be started', async () => {
      refuseForIdentity();
      vi.mocked(usersApi.createIdentitySession).mockRejectedValue(
        new Error('down'),
      );
      const { i18n } = renderWithProviders(<Pricing />);

      fireEvent.click(await openVerificationNotice(i18n!));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n!.t('pricingPage.verify_error'),
        ),
      );
      expect(location.href).toBe('/');
    });

    it('stays on the page when the verification answers with no address', async () => {
      refuseForIdentity();
      vi.mocked(usersApi.createIdentitySession).mockResolvedValue({});
      const { i18n } = renderWithProviders(<Pricing />);

      fireEvent.click(await openVerificationNotice(i18n!));

      await waitFor(() =>
        expect(usersApi.createIdentitySession).toHaveBeenCalled(),
      );
      expect(location.href).toBe('/');
      expect(toast.error).not.toHaveBeenCalled();
    });
  });
});
