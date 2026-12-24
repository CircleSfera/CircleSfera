import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { renderWithProviders } from '../../test/test-utils';
import RefundsTab from './RefundsTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: { getHandRefunds: vi.fn(), settleHandRefund: vi.fn() },
}));

const refund = (overrides: Record<string, unknown> = {}) => ({
  kind: 'AD_CAMPAIGN',
  id: 'pay-1',
  amountCents: 2420,
  currency: 'EUR',
  refundedCents: 0,
  transferredCents: 0,
  takenBackCents: 0,
  reason: 'FAILED',
  canSettle: true,
  since: '2026-12-01T00:00:00.000Z',
  payer: { id: 'u-1', email: 'ana@example.com' },
  stripePaymentIntentId: 'pi_1',
  ...overrides,
});
const list = (data: unknown[]) => {
  vi.mocked(adminApi.getHandRefunds).mockResolvedValue({
    data: {
      data,
      meta: { page: 1, limit: 20, total: data.length, totalPages: 1 },
    },
  } as never);
};

describe('RefundsTab', () => {
  const onToast = vi.fn();
  const open = async () => {
    renderWithProviders(<RefundsTab onToast={onToast} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Record refund' }),
    );
    return within(await screen.findByRole('dialog'));
  };
  const NOTE = 'Transfer of 12 January';

  beforeEach(() => {
    vi.clearAllMocks();
    list([refund()]);
  });

  it('says how much, to whom, for what, and what to do about it', async () => {
    renderWithProviders(<RefundsTab onToast={onToast} />);

    expect(await screen.findByText(/24[.,]20/)).toBeInTheDocument();
    expect(screen.getByText('ana@example.com')).toBeInTheDocument();
    expect(screen.getByText('Advertising campaign')).toBeInTheDocument();
    expect(screen.getByText(/could not make the refund/)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'See the payment in Stripe' }),
    ).toHaveAttribute('href', 'https://dashboard.stripe.com/payments/pi_1');
  });

  it('offers nothing to record while the bank decides', async () => {
    list([refund({ reason: 'WAITING_BANK', canSettle: false })]);
    renderWithProviders(<RefundsTab onToast={onToast} />);

    expect(await screen.findByText(/Give nothing back/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Record refund' }),
    ).not.toBeInTheDocument();
  });

  it('says what is back already, and offers no transfer when nothing is left', async () => {
    list([
      refund({
        reason: 'REFUNDED_OUTSIDE',
        amountCents: 0,
        refundedCents: 2420,
        transferredCents: 200,
        takenBackCents: 300,
      }),
    ]);
    const dialog = await open();

    expect(
      screen.getByText(/already covers what was owed/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Refunded from Stripe: .*24\.20/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Sent by transfer: .*2\.00/)).toBeInTheDocument();
    expect(
      screen.getByText(/Returned by the bank: .*3\.00/),
    ).toBeInTheDocument();
    expect(
      dialog.getAllByRole('option').map((option) => option.textContent),
    ).toEqual(['Choose an option', 'Nothing else to give back']);
  });

  it('says that nothing waits', async () => {
    list([]);
    renderWithProviders(<RefundsTab onToast={onToast} />);
    expect(await screen.findByText('No refunds waiting')).toBeInTheDocument();
  });

  it('records a transfer with its amount in cents and its note', async () => {
    vi.mocked(adminApi.settleHandRefund).mockResolvedValue({} as never);
    const dialog = await open();
    const save = dialog.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();

    fireEvent.change(dialog.getByLabelText('How it was settled'), {
      target: { value: 'BANK_TRANSFER' },
    });
    fireEvent.change(dialog.getByLabelText('What proves it'), {
      target: { value: `  ${NOTE}  ` },
    });
    const amount = dialog.getByLabelText('Amount given back, in euros');
    expect(amount).toHaveValue('24.20');
    for (const wrong of ['24.21', '0', 'ten', '']) {
      fireEvent.change(amount, { target: { value: wrong } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(amount, { target: { value: '12,5' } });
    fireEvent.click(save);

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Refund recorded', 'success'),
    );
    expect(adminApi.settleHandRefund).toHaveBeenCalledWith(
      'AD_CAMPAIGN',
      'pay-1',
      {
        way: 'BANK_TRANSFER',
        amountCents: 1250,
        owedCents: 2420,
        note: NOTE,
      },
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(adminApi.getHandRefunds).toHaveBeenCalledTimes(2);
  });

  it('leaves alone the form of another, opened while one was being saved', async () => {
    let answer = (_: unknown) => {};
    vi.mocked(adminApi.settleHandRefund).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    list([refund(), refund({ id: 'pay-2' })]);
    renderWithProviders(<RefundsTab onToast={onToast} />);
    const settleOf = async (index: number) =>
      fireEvent.click(
        (await screen.findAllByRole('button', { name: 'Record refund' }))[
          index
        ],
      );
    const write = (note: string) =>
      fireEvent.change(screen.getByLabelText('What proves it'), {
        target: { value: note },
      });
    await settleOf(0);
    fireEvent.change(await screen.findByLabelText('How it was settled'), {
      target: { value: 'NOTHING_OWED' },
    });
    write(NOTE);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settleOf(1);
    write('The other one');
    answer({});

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Refund recorded', 'success'),
    );
    expect(screen.getByLabelText('What proves it')).toHaveValue(
      'The other one',
    );
  });

  it('asks for no amount when nothing was owed', async () => {
    vi.mocked(adminApi.settleHandRefund).mockResolvedValue({} as never);
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText('How it was settled'), {
      target: { value: 'NOTHING_OWED' },
    });
    expect(
      dialog.queryByLabelText('Amount given back, in euros'),
    ).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('What proves it'), {
      target: { value: NOTE },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(adminApi.settleHandRefund).toHaveBeenCalledWith(
        'AD_CAMPAIGN',
        'pay-1',
        { way: 'NOTHING_OWED', owedCents: 2420, note: NOTE },
      ),
    );
  });

  it('takes the new figure, and says so, when what is owed has changed', async () => {
    vi.mocked(adminApi.settleHandRefund).mockRejectedValueOnce({
      response: { status: 409, data: { errorCode: 'REFUND_OWED_CHANGED' } },
    });
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText('How it was settled'), {
      target: { value: 'BANK_TRANSFER' },
    });
    fireEvent.change(dialog.getByLabelText('Amount given back, in euros'), {
      target: { value: '10' },
    });
    fireEvent.change(dialog.getByLabelText('What proves it'), {
      target: { value: NOTE },
    });
    list([refund({ amountCents: 1420, transferredCents: 1000 })]);
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      /it is now .*14\.20.* not written down already/,
    );
    expect(onToast).toHaveBeenCalledWith(
      expect.stringContaining('Not saved'),
      'error',
    );
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(adminApi.settleHandRefund).toHaveBeenLastCalledWith(
        'AD_CAMPAIGN',
        'pay-1',
        expect.objectContaining({ amountCents: 1000, owedCents: 1420 }),
      ),
    );
  });

  it('says so when somebody else settled it, and keeps what was written', async () => {
    vi.mocked(adminApi.settleHandRefund).mockRejectedValue({
      response: { status: 409, data: { errorCode: 'REFUND_ALREADY_SETTLED' } },
    });
    const dialog = await open();
    fireEvent.change(dialog.getByLabelText('How it was settled'), {
      target: { value: 'NOTHING_OWED' },
    });
    fireEvent.change(dialog.getByLabelText('What proves it'), {
      target: { value: NOTE },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        'This refund was already settled.',
        'error',
      ),
    );
    expect(dialog.getByLabelText('What proves it')).toHaveValue(NOTE);
  });
});
