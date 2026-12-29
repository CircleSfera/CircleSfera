import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentsApi } from '../../services/payments.service';
import { renderWithProviders } from '../../test/test-utils';
import PlanOptions from './PlanOptions';

vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock('../../services/payments.service', () => ({
  paymentsApi: {
    getPlans: vi.fn(),
    getBillingStatus: vi.fn(),
    previewPlanChange: vi.fn(),
    keepPlan: vi.fn(),
  },
}));
const auth = vi.hoisted(() => ({ accountType: 'CREATOR' }));
vi.mock('../../stores/authStore', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ profile: auth }),
}));

const PLANS = [
  { id: 'plus', name: 'Plus', priceCents: 399, yearlyPriceCents: 3990 },
  {
    id: 'creator',
    name: 'Creator',
    priceCents: 1499,
    yearlyPriceCents: 14990,
    forAccountType: 'CREATOR',
  },
  {
    id: 'business',
    name: 'Business',
    priceCents: 4999,
    yearlyPriceCents: 49990,
    forAccountType: 'BUSINESS',
  },
];
const held = {
  planId: 'plus',
  planName: 'Plus',
  billingInterval: 'month',
  currency: 'EUR',
  currentPeriodEnd: '2026-12-01T00:00:00.000Z',
  changeable: true,
  nextPlan: null,
};
const coming = {
  ...held,
  planId: 'creator',
  planName: 'Creator',
  changeable: false,
  nextPlan: { id: 'plus', name: 'Plus', priceCents: 399 },
};

describe('PlanOptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.accountType = 'CREATOR';
    vi.mocked(paymentsApi.getPlans).mockResolvedValue(PLANS);
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({});
    vi.mocked(paymentsApi.previewPlanChange).mockReturnValue(
      new Promise(() => {}),
    );
  });

  it('keeps saying why a change was refused once the plan has no other to change for', async () => {
    vi.mocked(paymentsApi.previewPlanChange).mockRejectedValue(new Error('no'));
    const { rerender } = renderWithProviders(
      <PlanOptions subscription={held} />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change to Creator' }),
    );
    expect(await screen.findByRole('alert')).toBeVisible();
    rerender(<PlanOptions subscription={{ ...held, changeable: false }} />);
    expect(screen.queryByTestId('plan-options')).toBeNull();
    expect(screen.getByRole('alert')).toBeVisible();
  });

  it('offers the other plans for this type of profile, and asks before changing', async () => {
    renderWithProviders(<PlanOptions subscription={held} />);
    expect(await screen.findByText('€14.99 a month')).toBeVisible();
    expect(screen.queryByText('Business')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Change to Creator' }));
    expect(
      screen.getByRole('dialog', { name: 'Change to Creator?' }),
    ).toBeVisible();
    expect(paymentsApi.previewPlanChange).toHaveBeenCalledWith('creator');
  });

  it('shows the yearly prices for a plan paid by the year', async () => {
    renderWithProviders(
      <PlanOptions subscription={{ ...held, billingInterval: 'year' }} />,
    );
    expect(await screen.findByText('€149.90 a year')).toBeVisible();
  });

  it('shows nothing when no other plan is for this profile, or when the plan cannot change now', async () => {
    auth.accountType = 'PERSONAL';
    const { rerender } = renderWithProviders(
      <PlanOptions subscription={held} />,
    );
    await waitFor(() => expect(paymentsApi.getPlans).toHaveBeenCalled());
    expect(screen.queryByTestId('plan-options')).toBeNull();
    auth.accountType = 'CREATOR';
    rerender(<PlanOptions subscription={{ ...held, changeable: false }} />);
    expect(screen.queryByTestId('plan-options')).toBeNull();
  });

  it('says which plan comes and when, and keeps the one held', async () => {
    vi.mocked(paymentsApi.keepPlan).mockResolvedValue({ subscription: held });
    const { queryClient } = renderWithProviders(
      <PlanOptions subscription={coming} />,
    );
    const setData = vi.spyOn(queryClient, 'setQueryData');
    expect(screen.getByTestId('next-plan')).toHaveTextContent(
      'Your plan moves to Plus on December 1, 2026, for €3.99 a month. Until then you keep Creator and pay nothing more.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Keep Creator' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('You keep Creator.'),
    );
    expect(setData).toHaveBeenCalledWith(['billingStatus'], {
      subscription: held,
    });
  });

  it('says why the plan could not be kept, and reads it again', async () => {
    vi.mocked(paymentsApi.keepPlan).mockRejectedValue(new Error('down'));
    const { queryClient } = renderWithProviders(
      <PlanOptions subscription={coming} />,
    );
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: 'Keep Creator' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['billingStatus'] });
  });

  it('cancelled, promises no other plan', () => {
    renderWithProviders(
      <PlanOptions subscription={{ ...coming, cancelAtPeriodEnd: true }} />,
    );
    expect(screen.queryByTestId('next-plan')).toBeNull();
  });
});
