import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { renderWithProviders } from '../../test/test-utils';
import DisputesTab from './DisputesTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: { getDisputes: vi.fn(), settleDispute: vi.fn() },
}));

const inDays = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
const dispute = (overrides: Record<string, unknown> = {}) => ({
  id: 'd-1',
  stripeDisputeId: 'dp_123',
  amountCents: 1999,
  currency: 'EUR',
  reason: 'fraudulent',
  status: 'needs_response',
  evidenceDueBy: inDays(2),
  openedAt: '2026-10-01T00:00:00.000Z',
  closedAt: null,
  stopsBuying: false,
  user: null,
  transaction: {
    id: 'tx-1',
    type: 'PROMOTION_PAYMENT',
    sender: { id: 'u-1', email: 'ana@example.com' },
  },
  ...overrides,
});
const onToast = vi.fn();
const list = (data: unknown[]) => ({
  data: {
    data,
    meta: {
      page: 1,
      limit: 20,
      total: data.length,
      totalPages: 1,
      openCount: data.length,
    },
  },
});

describe('DisputesTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens on the open disputes', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(list([]) as never);
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(await screen.findByText('No open disputes')).toBeInTheDocument();
    expect(adminApi.getDisputes).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'open' }),
    );
  });

  it('shows the amount, the reason, the state and the days left to answer', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([dispute()]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(await screen.findByText(/19[.,]99/)).toBeInTheDocument();
    expect(screen.getByText('ana@example.com')).toBeInTheDocument();
    expect(screen.getByText('Needs response')).toBeInTheDocument();
    expect(
      screen.getByText('Payment not recognised (fraud)'),
    ).toBeInTheDocument();
    expect(screen.getByText(/2 days left/)).toBeInTheDocument();
  });

  it('gives each dispute a card of its own, not a row inside one card', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([dispute(), dispute({ id: 'd-2' })]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    const amounts = await screen.findAllByText(/19[.,]99/);
    expect(amounts).toHaveLength(2);
    const rows = amounts.map((one) => one.closest('.rounded-xl'));
    expect(rows[0]).not.toBe(rows[1]);
    // No card around the two cards.
    expect(rows[0]?.parentElement?.closest('.rounded-xl')).toBeNull();
  });

  it('links an open dispute to the provider to answer it', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([dispute()]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    const link = await screen.findByRole('link', { name: /Answer in Stripe/ });
    expect(link).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com/disputes/dp_123',
    );
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows a closed dispute with no deadline, and a reason it does not know as received', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([
        dispute({
          status: 'lost',
          reason: 'bank_cannot_process',
          evidenceDueBy: null,
          closedAt: '2026-10-05T00:00:00.000Z',
          transaction: null,
        }),
      ]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(await screen.findByText('Lost')).toBeInTheDocument();
    expect(screen.getByText('bank_cannot_process')).toBeInTheDocument();
    expect(screen.getByText('Payment of a plan')).toBeInTheDocument();
    expect(screen.queryByText(/Answer before/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open in Stripe/ })).toBeVisible();
  });

  it('names the account of a dispute of a plan invoice, and says what it is of', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([
        dispute({
          transaction: null,
          user: { id: 'u-9', email: 'luz@example.com' },
        }),
      ]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(await screen.findByText('luz@example.com')).toBeInTheDocument();
    expect(screen.getByText('Payment of a plan')).toBeInTheDocument();
  });

  it('says the account is not known when a payment has lost its sender', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([
        dispute({
          transaction: { id: 'tx-1', type: 'PROMOTION_PAYMENT', sender: null },
        }),
      ]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(await screen.findByText('Account not known')).toBeInTheDocument();
    expect(screen.queryByText('Payment of a plan')).not.toBeInTheDocument();
  });

  it('says when the deadline has passed', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([dispute({ evidenceDueBy: inDays(-2) })]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(
      await screen.findByText(/The deadline ended on/),
    ).toBeInTheDocument();
  });

  it('asks for every dispute when "All" is chosen', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(list([]) as never);
    renderWithProviders(<DisputesTab onToast={onToast} />);
    await screen.findByText('No open disputes');

    fireEvent.click(screen.getByRole('button', { name: 'All' }));

    await waitFor(() =>
      expect(adminApi.getDisputes).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: undefined, page: 1 }),
      ),
    );
  });

  it('settles a lost one that keeps the person from buying, with its note', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([
        dispute({
          status: 'lost',
          closedAt: '2026-11-01T00:00:00.000Z',
          stopsBuying: true,
        }),
      ]) as never,
    );
    vi.mocked(adminApi.settleDispute).mockResolvedValue({} as never);
    renderWithProviders(<DisputesTab onToast={onToast} />);

    expect(
      await screen.findByText(/this person cannot buy advertising or/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as settled' }));
    const save = await screen.findByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What was agreed'), {
      target: { value: ' Paid by transfer ' },
    });
    fireEvent.click(save);

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Dispute settled', 'success'),
    );
    expect(adminApi.settleDispute).toHaveBeenCalledWith(
      'd-1',
      'Paid by transfer',
    );
  });

  it('leaves alone the form of another, opened while one was being saved', async () => {
    const lost = {
      status: 'lost',
      closedAt: '2026-11-01T00:00:00.000Z',
      stopsBuying: true,
    };
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([dispute(lost), dispute({ ...lost, id: 'd-2' })]) as never,
    );
    let answer = (_: unknown) => {};
    vi.mocked(adminApi.settleDispute).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);
    const write = async (index: number, note: string) => {
      fireEvent.click(
        (await screen.findAllByRole('button', { name: 'Mark as settled' }))[
          index
        ],
      );
      fireEvent.change(await screen.findByLabelText('What was agreed'), {
        target: { value: note },
      });
    };
    await write(0, 'Paid by transfer');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await write(1, 'The other one');
    answer({});

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Dispute settled', 'success'),
    );
    expect(screen.getByLabelText('What was agreed')).toHaveValue(
      'The other one',
    );
  });

  it('offers nothing to settle on any other', async () => {
    vi.mocked(adminApi.getDisputes).mockResolvedValue(
      list([dispute()]) as never,
    );
    renderWithProviders(<DisputesTab onToast={onToast} />);
    await screen.findByText('ana@example.com');
    expect(
      screen.queryByRole('button', { name: 'Mark as settled' }),
    ).not.toBeInTheDocument();
  });
});
