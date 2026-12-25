import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import catalog from '../../locales/en.json';
import { adminApi } from '../../services/admin.service';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import { renderWithProviders } from '../../test/test-utils';
import FirewallTab from './FirewallTab';
import WaitlistTab from './WaitlistTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: {
    getWaitlist: vi.fn(),
    createWaitlist: vi.fn(),
    updateWaitlist: vi.fn(),
    deleteWaitlist: vi.fn(),
    getWaitlistOpening: vi.fn(),
  },
}));
vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock('./FirewallRulesTab', () => ({
  default: ({
    onToast,
    views,
  }: {
    onToast: (m: string, t: string) => void;
    views: React.ReactNode;
  }) => (
    <>
      {/* The section hands each view its switch, to show in its own bar. */}
      {views}
      <button type="button" onClick={() => onToast('from rules', 'success')}>
        rules view
      </button>
    </>
  ),
}));
vi.mock('./FirewallSignaturesTab', () => ({
  default: ({
    onToast,
    views,
  }: {
    onToast: (m: string, t: string) => void;
    views: React.ReactNode;
  }) => (
    <>
      {/* The section hands each view its switch, to show in its own bar. */}
      {views}
      <button type="button" onClick={() => onToast('from signatures', 'error')}>
        signatures view
      </button>
    </>
  ),
}));

const api = vi.mocked(adminApi);
const en = (key: 'tab_rules' | 'tab_signatures') => catalog.admin.firewall[key];

const entry = (id: string, over: object = {}) => ({
  id,
  email: `${id}@example.com`,
  name: `Person ${id}`,
  status: 'VALID',
  createdAt: '2026-03-10T11:00:00Z',
  updatedAt: '2026-03-10T11:00:00Z',
  ...over,
});
const list = <T,>(rows: T[], pageNumber = 1, totalPages = 1) => ({
  data: {
    data: rows,
    meta: {
      total: rows.length * totalPages,
      page: pageNumber,
      limit: 10,
      totalPages,
    },
  },
});
const rowOf = (text: string) =>
  screen
    .getAllByText(text)
    .map((el) => el.closest('[data-admin-row]'))
    .find(Boolean) as HTMLElement;
const detail = () => screen.getByRole('region', { name: 'Detail' });

describe('WaitlistTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getWaitlist.mockResolvedValue(list([]) as never);
    api.createWaitlist.mockResolvedValue({} as never);
    api.updateWaitlist.mockResolvedValue({} as never);
    api.deleteWaitlist.mockResolvedValue({} as never);
  });

  it('says the list is empty and counts nobody', async () => {
    renderWithProviders(<WaitlistTab />);

    expect(
      await screen.findByText('Nobody on the Waitlist'),
    ).toBeInTheDocument();
    expect(api.getWaitlist).toHaveBeenCalledWith(1, 10, undefined);
    expect(screen.getByText('Total: 0 interested')).toBeInTheDocument();
  });

  it('says when each was told that accounts can be created', async () => {
    api.getWaitlist.mockResolvedValue(
      list([entry('ana', { toldOpenAt: '2026-04-02T11:00:00Z' })]) as never,
    );
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Person ana');
    expect(
      within(rowOf('Person ana')).getByText(/^Told on .*2026/),
    ).toBeInTheDocument();
  });

  it('offers to tell the list only to staff who may write to many at once', async () => {
    api.getWaitlistOpening.mockResolvedValue({
      data: { open: true, waiting: 2, next: 2 },
    } as never);
    const signedInWith = (permissions: string[]) =>
      useAdminAuthStore.setState({
        admin: { roles: [], permissions } as never,
      });
    try {
      signedInWith(['users']);
      const { unmount } = renderWithProviders(<WaitlistTab />);
      await screen.findByText('Nobody on the Waitlist');
      expect(api.getWaitlistOpening).not.toHaveBeenCalled();
      unmount();

      signedInWith(['system']);
      renderWithProviders(<WaitlistTab />);
      expect(
        await screen.findByRole('button', {
          name: catalog.admin.waitlist.opening.button,
        }),
      ).toBeInTheDocument();
    } finally {
      useAdminAuthStore.setState({ admin: null });
    }
  });

  it('lists each person with their state, and searches from the first page', async () => {
    api.getWaitlist.mockImplementation((pageNumber = 1, _limit, search) =>
      Promise.resolve(
        (search
          ? list([entry('found', { name: null, status: 'REGISTERED' })])
          : list([entry(`p${pageNumber}`)], pageNumber, 3)) as never,
      ),
    );
    renderWithProviders(<WaitlistTab />);

    await screen.findByText('Person p1');
    expect(screen.getByText('Total: 3 interested')).toBeInTheDocument();
    expect(
      within(rowOf('Person p1')).getByText('p1@example.com'),
    ).toBeInTheDocument();
    expect(within(rowOf('Person p1')).getByText('Valid')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('Person p2');
    expect(api.getWaitlist).toHaveBeenLastCalledWith(2, 10, undefined);

    fireEvent.change(
      screen.getByRole('textbox', { name: 'Search the Waitlist...' }),
      { target: { value: 'found' } },
    );
    await waitFor(() =>
      expect(api.getWaitlist).toHaveBeenLastCalledWith(1, 10, 'found'),
    );
    const row = await waitFor(() => rowOf('No name'));
    expect(within(row).getByText('found@example.com')).toBeInTheDocument();
    expect(within(row).getByText('Registered')).toBeInTheDocument();
  });

  it('adds a person by email, with the name when given', async () => {
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Nobody on the Waitlist');

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Add to the Waitlist')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Email' }), {
      target: { value: '  new@example.com ' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: ' New Person ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(api.createWaitlist).toHaveBeenCalledWith({
        email: 'new@example.com',
        name: 'New Person',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(toast.success).toHaveBeenCalledWith('Added to the Waitlist');
    expect(api.getWaitlist).toHaveBeenCalledTimes(2);

    // The form starts empty the next time.
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(
      within(await screen.findByRole('dialog')).getByRole('textbox', {
        name: 'Email',
      }),
    ).toHaveValue('');
  });

  it('adds without a name, and adds nothing without an email', async () => {
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Nobody on the Waitlist');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Email' }), {
      target: { value: '   ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(api.createWaitlist).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Email' }), {
      target: { value: 'solo@example.com' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(api.createWaitlist).toHaveBeenCalledWith({
        email: 'solo@example.com',
        name: undefined,
      }),
    );
  });

  it('says so when a person cannot be added and keeps what was typed', async () => {
    api.createWaitlist.mockRejectedValue(new Error('duplicate'));
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Nobody on the Waitlist');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Email' }), {
      target: { value: 'dup@example.com' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not add to the Waitlist'),
    );
    expect(
      within(screen.getByRole('dialog')).getByRole('textbox', {
        name: 'Email',
      }),
    ).toHaveValue('dup@example.com');

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Cancel',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
  });

  it('opens a person to edit and saves name, email and state', async () => {
    api.getWaitlist.mockResolvedValue(list([entry('a')]) as never);
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Person a');

    // The row itself opens the person: it has no button to say so.
    fireEvent.click(rowOf('Person a'));
    const form = detail();
    expect(within(form).getByText('Edit entry')).toBeInTheDocument();
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveValue(
      'Person a',
    );
    expect(within(form).getByRole('textbox', { name: 'Email' })).toHaveValue(
      'a@example.com',
    );
    expect(within(form).getByRole('combobox', { name: 'Status' })).toHaveValue(
      'VALID',
    );

    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Renamed' },
    });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Status' }), {
      target: { value: 'REGISTERED' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.updateWaitlist).toHaveBeenCalledWith('a', {
        name: 'Renamed',
        email: 'a@example.com',
        status: 'REGISTERED',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText('Edit entry')).not.toBeInTheDocument(),
    );
    expect(toast.success).toHaveBeenCalledWith('Entry saved');
    expect(api.getWaitlist).toHaveBeenCalledTimes(2);
  });

  it('leaves the edit without saving, and says so when saving fails', async () => {
    api.updateWaitlist.mockRejectedValue(new Error('no'));
    api.getWaitlist.mockResolvedValue(
      list([entry('a', { name: null })]) as never,
    );
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('No name');

    fireEvent.click(rowOf('No name'));
    expect(within(detail()).getByRole('textbox', { name: 'Name' })).toHaveValue(
      '',
    );
    fireEvent.click(within(detail()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Edit entry')).not.toBeInTheDocument();
    expect(api.updateWaitlist).not.toHaveBeenCalled();

    fireEvent.click(rowOf('No name'));
    fireEvent.change(within(detail()).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Now named' },
    });
    fireEvent.click(within(detail()).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not save the entry'),
    );
    expect(within(detail()).getByText('Edit entry')).toBeInTheDocument();
  });

  it('deletes a person only after confirming, and closes them if open', async () => {
    api.getWaitlist.mockResolvedValue(list([entry('a')]) as never);
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Person a');
    fireEvent.click(rowOf('Person a'));

    const remove = async () => {
      fireEvent.click(
        within(rowOf('Person a')).getByRole('button', { name: 'More actions' }),
      );
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      return screen.findByRole('dialog');
    };

    fireEvent.click(
      within(await remove()).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(api.deleteWaitlist).not.toHaveBeenCalled();

    const dialog = await remove();
    expect(within(dialog).getByText('Delete entry?')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.deleteWaitlist).toHaveBeenCalledWith('a'));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Entry deleted'),
    );
    expect(screen.queryByText('Edit entry')).not.toBeInTheDocument();
  });

  it('says so when a person cannot be deleted', async () => {
    api.deleteWaitlist.mockRejectedValue(new Error('no'));
    api.getWaitlist.mockResolvedValue(list([entry('a')]) as never);
    renderWithProviders(<WaitlistTab />);
    await screen.findByText('Person a');

    fireEvent.click(
      within(rowOf('Person a')).getByRole('button', { name: 'More actions' }),
    );
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Delete',
      }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not delete the entry'),
    );
    expect(screen.getByText('Person a')).toBeInTheDocument();
  });
});

describe('FirewallTab', () => {
  it('shows the rules first and switches to the signatures and back', () => {
    const onToast = vi.fn();
    renderWithProviders(<FirewallTab onToast={onToast} />);

    // The switch sits in the bar of each view, so it is read again.
    const rules = () => screen.getByRole('button', { name: en('tab_rules') });
    const signatures = () =>
      screen.getByRole('button', { name: en('tab_signatures') });
    expect(screen.getByText('rules view')).toBeInTheDocument();
    expect(rules()).toHaveAttribute('aria-pressed', 'true');
    expect(signatures()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByText('rules view'));
    expect(onToast).toHaveBeenLastCalledWith('from rules', 'success');

    fireEvent.click(signatures());
    expect(screen.queryByText('rules view')).not.toBeInTheDocument();
    expect(signatures()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText('signatures view'));
    expect(onToast).toHaveBeenLastCalledWith('from signatures', 'error');

    fireEvent.click(rules());
    expect(screen.getByText('rules view')).toBeInTheDocument();
  });
});
