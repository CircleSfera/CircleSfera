import { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { companyVerificationStaffApi } from '../../services/companyVerification.service';
import { renderWithProviders } from '../../test/test-utils';
import { adminToast } from './adminToast';
import CompanyVerificationsTab from './CompanyVerificationsTab';

vi.mock('../../services/companyVerification.service', () => ({
  companyVerificationStaffApi: {
    queue: vi.fn(),
    searchKept: vi.fn(),
    keptNumber: vi.fn(),
    keptDocument: vi.fn(),
  },
}));
vi.mock('./adminToast', () => ({ adminToast: vi.fn() }));

const api = vi.mocked(companyVerificationStaffApi);

const kept = (over = {}) => ({
  id: 'app-1',
  status: 'APPROVED' as const,
  kind: 'COMPANY' as const,
  legalName: 'Acme SL',
  country: 'ES',
  domain: 'acme.es',
  decidedAt: '2026-11-14T10:00:00Z',
  endedAt: null as string | null,
  deletedFrom: null as string | null,
  username: 'acme' as string | null,
  documents: [{ id: 'd1' }],
  ...over,
});

const P = 'admin.company_verifications';

async function look(
  items: ReturnType<typeof kept>[],
  more = false,
  queryClient?: QueryClient,
) {
  api.searchKept.mockResolvedValue({ items, more });
  const view = renderWithProviders(<CompanyVerificationsTab />, {
    queryClient,
  });
  const t = view.i18n!.t;
  fireEvent.click(screen.getByRole('button', { name: t(`${P}.view_kept`) }));
  const field = screen.getByLabelText(t(`${P}.kept.search`));
  const button = screen.getByRole('button', {
    name: t(`${P}.kept.search_action`),
  });
  return { t, field, button };
}

describe('KeptCompanies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.queue.mockResolvedValue({ items: [], total: 0 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('looks for three characters or more, and says when there is none', async () => {
    const { t, field, button } = await look([]);
    fireEvent.change(field, { target: { value: ' ac ' } });
    expect(button).toBeDisabled();
    fireEvent.change(field, { target: { value: ' acme ' } });
    fireEvent.click(button);
    expect(
      await screen.findByText(t(`${P}.kept.none_title`)),
    ).toBeInTheDocument();
    expect(api.searchKept).toHaveBeenCalledWith('acme', undefined);
  });

  it('opens nothing until a reason is chosen, and sends it with each opening', async () => {
    const { t, field, button } = await look([kept()]);
    fireEvent.change(field, { target: { value: 'acme' } });
    fireEvent.click(button);
    const card = within(await screen.findByTestId('kept-company-app-1'));
    const number = card.getByRole('button', {
      name: t(`${P}.kept.show_number`),
    });
    const file = card.getByRole('button', {
      name: t(`${P}.kept.document`, { number: 1 }),
    });
    expect(number).toBeDisabled();
    expect(file).toBeDisabled();

    fireEvent.change(card.getByLabelText(t(`${P}.kept.reason`)), {
      target: { value: 'AUTHORITY' },
    });
    api.keptNumber.mockResolvedValue({
      taxId: 'B12345674',
      registrationNumber: null,
    });
    fireEvent.click(number);
    expect(await card.findByText('B12345674')).toBeInTheDocument();
    expect(api.keptNumber).toHaveBeenCalledWith('app-1', 'AUTHORITY');

    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as never);
    URL.createObjectURL = vi.fn(() => 'blob:x');
    api.keptDocument.mockResolvedValue(new Blob(['%PDF']));
    fireEvent.click(file);
    await waitFor(() => expect(tab.location.href).toBe('blob:x'));
    expect(api.keptDocument).toHaveBeenCalledWith('app-1', 'd1', 'AUTHORITY');
    expect(tab.opener).toBeNull();
  });

  it('says that the account is gone, when it ended and from when it is deleted', async () => {
    const { t, field, button } = await look(
      [
        kept({
          username: null,
          endedAt: '2026-12-01T10:00:00Z',
          deletedFrom: '2027-12-01T10:00:00Z',
          documents: [],
        }),
      ],
      true,
    );
    fireEvent.change(field, { target: { value: 'acme' } });
    fireEvent.click(button);
    const card = await screen.findByTestId('kept-company-app-1');
    for (const key of [
      'account_gone',
      'ended_on',
      'deleted_from',
      'no_documents',
    ]) {
      expect(card).toHaveTextContent(t(`${P}.kept.${key}`));
    }
  });

  it('shows those that follow under the ones already there, of what was looked for', async () => {
    const { t, field, button } = await look([kept()], true);
    fireEvent.change(field, { target: { value: 'acme' } });
    fireEvent.click(button);
    const more = await screen.findByRole('button', {
      name: t(`${P}.kept.more`),
    });
    fireEvent.change(field, { target: { value: 'another' } });
    api.searchKept.mockResolvedValue({
      items: [kept({ id: 'app-2' })],
      more: false,
    });
    fireEvent.click(more);
    expect(await screen.findByTestId('kept-company-app-2')).toBeInTheDocument();
    expect(screen.getByTestId('kept-company-app-1')).toBeInTheDocument();
    expect(more).not.toBeInTheDocument();
    expect(api.searchKept).toHaveBeenLastCalledWith('acme', 'app-1');
  });

  it('keeps nothing of what was found or read once the view is left', async () => {
    const queryClient = new QueryClient();
    const { t, field, button } = await look([kept()], false, queryClient);
    fireEvent.change(field, { target: { value: 'acme' } });
    fireEvent.click(button);
    const card = within(await screen.findByTestId('kept-company-app-1'));
    fireEvent.change(card.getByLabelText(t(`${P}.kept.reason`)), {
      target: { value: 'CLAIM' },
    });
    api.keptNumber.mockResolvedValue({
      taxId: 'B12345674',
      registrationNumber: null,
    });
    fireEvent.click(
      card.getByRole('button', { name: t(`${P}.kept.show_number`) }),
    );
    await card.findByText('B12345674');
    // One still on its way when the view is left.
    let arrive = (_: { items: []; more: boolean }) => {};
    api.searchKept.mockReturnValue(
      new Promise((resolve) => {
        arrive = resolve;
      }),
    );
    fireEvent.click(button);
    fireEvent.click(
      screen.getByRole('button', { name: t(`${P}.view_waiting`) }),
    );
    arrive({ items: [], more: false });
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0),
    );
  });

  it('says when the search, the number or the document fails', async () => {
    const { t, field, button } = await look([kept()]);
    fireEvent.change(field, { target: { value: 'acme' } });
    api.searchKept.mockRejectedValueOnce(new Error('down'));
    fireEvent.click(button);
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        t(`${P}.kept.search_failed`),
        'error',
      ),
    );
    fireEvent.click(button);
    const card = within(await screen.findByTestId('kept-company-app-1'));
    fireEvent.change(card.getByLabelText(t(`${P}.kept.reason`)), {
      target: { value: 'CLAIM' },
    });
    api.keptNumber.mockRejectedValue(new Error('down'));
    fireEvent.click(
      card.getByRole('button', { name: t(`${P}.kept.show_number`) }),
    );
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        t(`${P}.kept.number_failed`),
        'error',
      ),
    );
    vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(
      card.getByRole('button', {
        name: t(`${P}.kept.document`, { number: 1 }),
      }),
    );
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        t(`${P}.document_blocked`),
        'error',
      ),
    );
    expect(api.keptDocument).not.toHaveBeenCalled();
  });
});
