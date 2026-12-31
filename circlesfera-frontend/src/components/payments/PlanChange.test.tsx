import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentsApi } from '../../services/payments.service';
import { profileApi } from '../../services/profile.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import { usePlanChange } from './PlanChange';

const prompt = vi.hoisted(() => vi.fn());
vi.mock('../../utils/identityVerification', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../utils/identityVerification')
  >()),
  promptIdentityVerification: prompt,
}));

vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock('../../services/payments.service', () => ({
  paymentsApi: {
    getBillingStatus: vi.fn(),
    previewPlanChange: vi.fn(),
    changePlan: vi.fn(),
  },
}));

vi.mock('../../services/profile.service', () => ({
  profileApi: { getMyProfile: vi.fn() },
}));

const OWN = { data: { id: 'me', verificationLevel: 'BUSINESS' } };
const CREATOR = { id: 'p-creator', name: 'Creator', features: ['studio_pro'] };
const UP = {
  planId: 'p-creator',
  planName: 'Creator',
  direction: 'up' as const,
  billingInterval: 'month',
  priceCents: 1499,
  currency: 'EUR',
  amountDueCents: 1233,
  startsAt: '2026-11-11T00:00:00.000Z',
};
const DOWN = {
  ...UP,
  planName: 'Plus',
  direction: 'down' as const,
  priceCents: 3990,
  billingInterval: 'year',
  amountDueCents: 0,
  startsAt: '2026-12-01T00:00:00.000Z',
};

function Harness({ plan = CREATOR }: { plan?: typeof CREATOR }) {
  const change = usePlanChange();
  return (
    <>
      {change.dialog}
      <button type="button" onClick={() => change.ask(plan)}>
        ask
      </button>
    </>
  );
}
const open = (plan?: typeof CREATOR, lng?: 'es') => {
  const rendered = renderWithProviders(<Harness plan={plan} />, lng && { lng });
  fireEvent.click(screen.getByRole('button', { name: 'ask' }));
  return rendered;
};
const refusal = (errorCode: string) =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status: 409, data: { errorCode } },
  });

describe('usePlanChange', () => {
  const originalLocation = window.location;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      subscription: { planName: 'Plus' },
    });
    vi.mocked(paymentsApi.previewPlanChange).mockResolvedValue(UP);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue(OWN as never);
    useAuthStore.setState({ profile: null });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('a higher-priced plan: says what is paid today, and pays it only once the person asks for it to start now', async () => {
    vi.mocked(paymentsApi.changePlan).mockResolvedValue({
      pending: false,
      paymentUrl: null,
    });
    const { queryClient } = open();
    const setData = vi.spyOn(queryClient, 'setQueryData');

    const pay = await screen.findByRole('button', { name: 'Pay €12.33' });
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Creator starts today, for €14.99 a month. What is left of the period you already paid for is taken off: today you pay €12.33',
    );
    expect(pay).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(pay);

    await waitFor(() =>
      expect(paymentsApi.changePlan).toHaveBeenCalledWith({
        planId: 'p-creator',
        direction: 'up',
        amountDueCents: 1233,
        withdrawalConsent: true,
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('You have Creator now.'),
    );
    expect(setData).toHaveBeenCalledWith(
      ['billingStatus'],
      expect.objectContaining({ paymentUrl: null }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    // What the plan gives is there without loading the app again.
    await waitFor(() =>
      expect(useAuthStore.getState().profile).toEqual(OWN.data),
    );
    expect(queryClient.getQueryData(['myProfile'])).toEqual(OWN);
  });

  it('a lower-priced plan: says when it starts, asks for no consent and pays nothing', async () => {
    vi.mocked(paymentsApi.previewPlanChange).mockResolvedValue(DOWN);
    vi.mocked(paymentsApi.changePlan).mockResolvedValue({ pending: false });
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      subscription: { planName: 'Business' },
    });
    open({ id: 'p-plus', name: 'Plus', features: [] });

    expect(
      await screen.findByText(
        /Plus starts on December 1, 2026, when your plan renews, for €39.90 a year. Until then you keep Business and pay nothing more/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    await waitFor(() =>
      expect(paymentsApi.changePlan).toHaveBeenCalledWith({
        planId: 'p-plus',
        direction: 'down',
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Your plan will change to Plus at the next renewal.',
      ),
    );
  });

  it('is in Spanish for a Spanish reader', async () => {
    open(undefined, 'es');
    expect(
      await screen.findByText(/Creator empieza hoy, por 14,99/),
    ).toBeVisible();
  });

  it('says that the add-on held ends with a plan that includes it', async () => {
    vi.mocked(paymentsApi.getBillingStatus).mockResolvedValue({
      subscription: { planName: 'Plus' },
      studioPro: { subscription: { status: 'ACTIVE' } },
    });
    open();
    expect(
      await screen.findByText(/your Edits Studio Pro add-on ends/),
    ).toBeVisible();
  });

  it('costing something else by now, shows it again to be accepted again', async () => {
    vi.mocked(paymentsApi.changePlan).mockRejectedValue(
      refusal('PLAN_CHANGE_OUTDATED'),
    );
    open();
    await screen.findByRole('button', { name: 'Pay €12.33' });
    vi.mocked(paymentsApi.previewPlanChange).mockResolvedValue({
      ...UP,
      amountDueCents: 1240,
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Pay €12.33' }));

    const again = await screen.findByRole('button', { name: 'Pay €12.40' });
    expect(again).toBeDisabled();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(toast.error).toHaveBeenCalledWith(
      'What this change costs today is no longer what you saw. Check it and accept it again.',
    );
  });

  it("opens the provider's page to pay when the charge waits for the person", async () => {
    const location = { href: 'http://localhost/' };
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: location,
    });
    vi.mocked(paymentsApi.changePlan).mockResolvedValue({
      pending: true,
      paymentUrl: 'https://pay.example/1',
    });
    open();
    const pay = await screen.findByRole('button', { name: 'Pay €12.33' });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(pay);
    await waitFor(() => expect(location.href).toBe('https://pay.example/1'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says that a charge is still being processed', async () => {
    vi.mocked(paymentsApi.changePlan).mockResolvedValue({
      pending: true,
      paymentUrl: null,
    });
    open();
    const pay = await screen.findByRole('button', { name: 'Pay €12.33' });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(pay);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Your payment is being processed. Creator starts as soon as it is paid.',
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  describe('while a charge is processed', () => {
    const waiting = async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.mocked(paymentsApi.changePlan).mockResolvedValue({
        pending: true,
        paymentUrl: null,
        subscription: { planName: 'Plus' },
      });
      const { queryClient } = open();
      const pay = await screen.findByRole('button', { name: 'Pay €12.33' });
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(pay);
      await waitFor(() => expect(toast).toHaveBeenCalled());
      return {
        queryClient,
        reads: vi.spyOn(queryClient, 'invalidateQueries'),
      };
    };
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reads the plan again until it is the new one, and then what it gives', async () => {
      const { queryClient, reads } = await waiting();
      await pass(11_000);
      expect(reads).toHaveBeenCalledWith({ queryKey: ['billingStatus'] });
      expect(profileApi.getMyProfile).not.toHaveBeenCalled();
      queryClient.setQueryData(['billingStatus'], {
        subscription: { planName: 'Creator' },
      });
      await pass(5_000);
      expect(useAuthStore.getState().profile).toEqual(OWN.data);
      reads.mockClear();
      await pass(60_000);
      expect(reads).not.toHaveBeenCalled();
    });

    it('stops after two minutes', async () => {
      const { reads } = await waiting();
      await pass(130_000);
      reads.mockClear();
      await pass(60_000);
      expect(reads).not.toHaveBeenCalled();
    });

    it('an older copy of the profile never replaces the one in use', async () => {
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        ...OWN,
        headers: { 'x-from-cache': '1' },
      } as never);
      const { queryClient } = await waiting();
      queryClient.setQueryData(['billingStatus'], {
        subscription: { planName: 'Creator' },
      });
      await pass(5_000);
      expect(profileApi.getMyProfile).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().profile).toBeNull();
    });

    it('a profile that cannot be read again leaves the change as it is', async () => {
      vi.mocked(profileApi.getMyProfile).mockRejectedValue(new Error('down'));
      const { queryClient } = await waiting();
      queryClient.setQueryData(['billingStatus'], {
        subscription: { planName: 'Creator' },
      });
      await pass(5_000);
      expect(profileApi.getMyProfile).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().profile).toBeNull();
    });
  });

  it('refused, closes, says why and reads the plan again', async () => {
    vi.mocked(paymentsApi.changePlan).mockRejectedValue(
      refusal('PLAN_CHANGE_COMING'),
    );
    const { queryClient } = open();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const pay = await screen.findByRole('button', { name: 'Pay €12.33' });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(pay);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('already changes at the next renewal'),
      ),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['billingStatus'] });
  });

  it.each(['IDENTITY_VERIFICATION_REQUIRED', 'PAYER_AGE_PROOF_REQUIRED'])(
    'needing the identity verified first (%s), closes and offers to verify it, saying why',
    async (code) => {
      const refused = refusal(code);
      vi.mocked(paymentsApi.previewPlanChange).mockRejectedValue(refused);
      open();
      await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
      expect(prompt).toHaveBeenCalledWith(expect.any(Function), refused);
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('when what it means cannot be read, says why and offers nothing to accept', async () => {
    vi.mocked(paymentsApi.previewPlanChange).mockRejectedValue(
      refusal('PLAN_NOT_FOUND'),
    );
    const { queryClient } = open();
    const reads = vi.spyOn(queryClient, 'invalidateQueries');
    expect(await screen.findByRole('alert')).toBeVisible();
    // Asking may have brought the plan in line with the provider.
    expect(reads).toHaveBeenCalledWith({ queryKey: ['billingStatus'] });
    expect(screen.getByRole('button', { name: 'Change' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(paymentsApi.changePlan).not.toHaveBeenCalled();
  });
});
