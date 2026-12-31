import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { renderWithProviders } from '../../test/test-utils';
import AuditLogTab from './AuditLogTab';
import HashtagsTab from './HashtagsTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: {
    getHashtags: vi.fn(),
    setHashtagHidden: vi.fn(),
    getAuditLogs: vi.fn(),
    exportAuditLogsCSV: vi.fn(),
    getUserDetail: vi.fn(),
  },
}));
// The search waits a moment before asking; here it asks at once.
vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

const page = <T,>(rows: T[], pageNumber = 1, totalPages = 1) => ({
  data: {
    data: rows,
    meta: {
      total: rows.length ? totalPages * 20 : 0,
      page: pageNumber,
      limit: 20,
      totalPages,
    },
  },
});

beforeEach(() => vi.clearAllMocks());

describe('HashtagsTab', () => {
  const tags = [
    {
      id: 'h1',
      tag: 'sunset',
      postCount: 120,
      isHidden: false,
      createdAt: '2026-03-01T10:00:00Z',
    },
    {
      id: 'h2',
      tag: 'coffee',
      postCount: 45,
      isHidden: true,
      createdAt: '2026-03-02T10:00:00Z',
    },
  ];

  it('lists the hashtags with how many posts use each, numbered from the first', async () => {
    vi.mocked(adminApi.getHashtags).mockResolvedValue(page(tags) as never);
    renderWithProviders(<HashtagsTab />);

    const table = await screen.findByRole('table');
    expect(adminApi.getHashtags).toHaveBeenCalledWith(1, 20, undefined, false);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .slice(0, 3)
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ['1', 'sunset', '120'],
      ['2', 'coffee', '45'],
    ]);
    expect(screen.getByText('120 posts')).toBeInTheDocument();
  });

  it('searches as it is typed, from the first page, and numbers the next page on', async () => {
    vi.mocked(adminApi.getHashtags).mockImplementation(
      (pageNumber = 1) =>
        Promise.resolve(page(tags, pageNumber as number, 3)) as never,
    );
    const { i18n } = renderWithProviders(<HashtagsTab />);
    await screen.findByRole('table');

    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('admin.table.next_page') }),
    );
    await waitFor(() =>
      expect(adminApi.getHashtags).toHaveBeenLastCalledWith(
        2,
        20,
        undefined,
        false,
      ),
    );
    expect(await screen.findByRole('cell', { name: '21' })).toBeInTheDocument();

    fireEvent.change(
      screen.getByRole('textbox', { name: 'Search hashtags...' }),
      {
        target: { value: 'sun' },
      },
    );
    await waitFor(() =>
      expect(adminApi.getHashtags).toHaveBeenLastCalledWith(
        1,
        20,
        'sun',
        false,
      ),
    );
  });

  it('asks before hiding a hashtag, hides it and reads the list again', async () => {
    vi.mocked(adminApi.getHashtags).mockResolvedValue(page(tags) as never);
    vi.mocked(adminApi.setHashtagHidden).mockResolvedValue({} as never);
    renderWithProviders(<HashtagsTab />);
    const table = await screen.findByRole('table');
    const [sunset, coffee] = within(table).getAllByRole('row').slice(1);
    // A row says what it is and offers the other.
    expect(sunset).toHaveTextContent('Visible');
    expect(coffee).toHaveTextContent('Hidden');
    expect(
      within(coffee).getByRole('button', { name: 'Show again' }),
    ).toBeVisible();

    fireEvent.click(within(sunset).getByRole('button', { name: 'Hide' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Hide #sunset?')).toBeInTheDocument();
    expect(adminApi.setHashtagHidden).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(adminApi.setHashtagHidden).not.toHaveBeenCalled();

    fireEvent.click(within(sunset).getByRole('button', { name: 'Hide' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Hide',
      }),
    );

    await waitFor(() =>
      expect(adminApi.setHashtagHidden).toHaveBeenCalledWith('h1', true),
    );
    await waitFor(() => expect(adminApi.getHashtags).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
  });

  it('shows a hidden hashtag again at once, with no question', async () => {
    vi.mocked(adminApi.getHashtags).mockResolvedValue(page(tags) as never);
    vi.mocked(adminApi.setHashtagHidden).mockResolvedValue({} as never);
    renderWithProviders(<HashtagsTab />);
    const table = await screen.findByRole('table');

    fireEvent.click(within(table).getByRole('button', { name: 'Show again' }));

    await waitFor(() =>
      expect(adminApi.setHashtagHidden).toHaveBeenCalledWith('h2', false),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the list as it was when the change is refused', async () => {
    vi.mocked(adminApi.getHashtags).mockResolvedValue(page(tags) as never);
    vi.mocked(adminApi.setHashtagHidden).mockRejectedValue(new Error('no'));
    renderWithProviders(<HashtagsTab />);
    const table = await screen.findByRole('table');

    fireEvent.click(within(table).getByRole('button', { name: 'Show again' }));

    await waitFor(() =>
      expect(adminApi.setHashtagHidden).toHaveBeenCalledTimes(1),
    );
    expect(adminApi.getHashtags).toHaveBeenCalledTimes(1);
  });

  it('narrows the list to the hidden ones, from the first page', async () => {
    vi.mocked(adminApi.getHashtags).mockResolvedValue(page([]) as never);
    renderWithProviders(<HashtagsTab />);
    await screen.findByText('No hashtags');

    fireEvent.click(screen.getByRole('button', { name: 'Hidden' }));

    await waitFor(() =>
      expect(adminApi.getHashtags).toHaveBeenLastCalledWith(
        1,
        20,
        undefined,
        true,
      ),
    );
    expect(await screen.findByText('No hidden hashtags')).toBeInTheDocument();
  });

  it('says there are no hashtags', async () => {
    vi.mocked(adminApi.getHashtags).mockResolvedValue(page([]) as never);
    renderWithProviders(<HashtagsTab />);

    expect(await screen.findByText('No hashtags')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('AuditLogTab', () => {
  const logs = [
    {
      id: 'a1',
      action: 'BAN_USER',
      adminId: 'staff-1',
      adminUsername: 'root',
      targetType: 'USER',
      targetId: 'user-123',
      details: 'spam ring',
      createdAt: '2026-03-01T10:00:00Z',
    },
    {
      id: 'a2',
      action: 'SOMETHING_NEW',
      adminUsername: 'ana',
      targetType: 'POST',
      targetId: 'post-9',
      details: null,
      createdAt: '2026-03-02T10:00:00Z',
    },
  ];
  const show = async (rows = logs) => {
    vi.mocked(adminApi.getAuditLogs).mockResolvedValue(page(rows) as never);
    const view = renderWithProviders(<AuditLogTab />);
    await waitFor(() => expect(adminApi.getAuditLogs).toHaveBeenCalled());
    return view;
  };

  it('lists what the staff did, who did it and to what, naming an action it does not know by its code', async () => {
    await show();

    expect(await screen.findByText('Banned user')).toBeInTheDocument();
    expect(screen.getByText('something new')).toBeInTheDocument();
    expect(screen.getByText('@root')).toBeInTheDocument();
    expect(screen.getByText('Account')).toBeInTheDocument();
    expect(adminApi.getAuditLogs).toHaveBeenCalledWith(1, 15, {
      action: undefined,
      search: undefined,
    });
  });

  it('opens an entry with its details and goes back to the list', async () => {
    await show();

    fireEvent.click(await screen.findByRole('button', { name: /Banned user/ }));

    expect(screen.getByText('user-123')).toBeInTheDocument();
    expect(screen.getByText('spam ring')).toBeInTheDocument();
    expect(screen.getByText('Target identifier')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByText('user-123')).not.toBeInTheDocument();
  });

  it('goes from an entry to everything its author did, and back to the whole log', async () => {
    await show();
    fireEvent.click(await screen.findByRole('button', { name: /Banned user/ }));

    fireEvent.click(
      screen.getByRole('button', { name: 'Everything by this person' }),
    );

    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenLastCalledWith(
        1,
        15,
        expect.objectContaining({ adminId: 'staff-1', userId: undefined }),
      ),
    );
    expect(screen.getByText('By root')).toBeInTheDocument();
    // The entry is closed: the list it was in is another one now.
    expect(screen.queryByText('spam ring')).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Stop filtering by staff member' }),
    );
    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenLastCalledWith(
        1,
        15,
        expect.objectContaining({ adminId: undefined }),
      ),
    );
    expect(screen.queryByText('By root')).not.toBeInTheDocument();
  });

  it('goes from an entry about an account to everything about it, and offers it for nothing else', async () => {
    vi.mocked(adminApi.getUserDetail).mockResolvedValue({
      data: { profile: { username: 'ana' } },
    } as never);
    await show();

    fireEvent.click(
      await screen.findByRole('button', { name: /something new/ }),
    );
    // A post is not an account, and the system wrote this entry.
    expect(
      screen.queryByRole('button', { name: 'Everything about this account' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Everything by this person' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    fireEvent.click(screen.getByRole('button', { name: /Banned user/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Everything about this account' }),
    );

    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenLastCalledWith(
        1,
        15,
        expect.objectContaining({ userId: 'user-123' }),
      ),
    );
    expect(await screen.findByText('Filtered by @ana')).toBeInTheDocument();
  });

  it('opens on what was done to the account named in the address', async () => {
    vi.mocked(adminApi.getUserDetail).mockResolvedValue({
      data: { profile: { username: 'ana' } },
    } as never);
    vi.mocked(adminApi.getAuditLogs).mockResolvedValue(page(logs) as never);
    renderWithProviders(<AuditLogTab />, {
      routerProps: {
        initialEntries: ['/audit?userId=user-123'],
        useTransitions: false,
      },
    });

    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenCalledWith(
        1,
        15,
        expect.objectContaining({ userId: 'user-123' }),
      ),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Clear user filter' }),
    );
    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenLastCalledWith(
        1,
        15,
        expect.objectContaining({ userId: undefined }),
      ),
    );
  });

  it('downloads what the list shows, with its filters, and says so when it cannot', async () => {
    const createObjectURL = vi.fn(() => 'blob:audit');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    vi.mocked(adminApi.exportAuditLogsCSV).mockResolvedValue({
      data: 'Date',
    } as never);
    await show();
    fireEvent.click(await screen.findByRole('button', { name: /Banned user/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Everything by this person' }),
    );
    await screen.findByText('By root');

    fireEvent.click(
      screen.getByRole('button', { name: 'Export what is shown' }),
    );

    await waitFor(() =>
      expect(adminApi.exportAuditLogsCSV).toHaveBeenCalledWith(
        expect.objectContaining({ adminId: 'staff-1' }),
      ),
    );
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:audit');

    vi.mocked(adminApi.exportAuditLogsCSV).mockRejectedValue(new Error('no'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Export what is shown' }),
    );
    await waitFor(() =>
      expect(adminApi.exportAuditLogsCSV).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('shows no details block for an entry that has none', async () => {
    await show();
    fireEvent.click(
      await screen.findByRole('button', { name: /something new/ }),
    );

    expect(screen.getByText('post-9')).toBeInTheDocument();
    expect(screen.queryByText('Details')).not.toBeInTheDocument();
  });

  it('filters by action and by text, from the first page', async () => {
    await show();
    await screen.findByText('Banned user');

    fireEvent.change(screen.getByRole('combobox', { name: 'Action' }), {
      target: { value: 'DELETE_POST' },
    });
    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenLastCalledWith(1, 15, {
        action: 'DELETE_POST',
        search: undefined,
      }),
    );

    fireEvent.change(
      screen.getByRole('textbox', { name: 'Operator or identifier...' }),
      {
        target: { value: '  root ' },
      },
    );
    await waitFor(() =>
      expect(adminApi.getAuditLogs).toHaveBeenLastCalledWith(1, 15, {
        action: 'DELETE_POST',
        search: 'root',
      }),
    );
  });

  it('offers every known action in the filter, by its name', async () => {
    await show();
    const options = within(
      screen.getByRole('combobox', { name: 'Action' }),
    ).getAllByRole('option');
    expect(options[0]).toHaveTextContent('All actions');
    expect(options).toHaveLength(44);
    const names = options.map((o) => o.textContent);
    expect(names).toContain('Deleted post');
    expect(names).toContain('Approved promotion');
    expect(names).toContain('Sent a newsletter');
    expect(names).toContain('Stopped a newsletter');
    expect(names).toContain('Two steps turned off');
    expect(names).toContain('Wrong date to turn off two steps');
  });

  it('says there is nothing, and says it differently when a filter is on', async () => {
    await show([]);
    expect(await screen.findByText('No audit records')).toBeInTheDocument();

    fireEvent.change(
      screen.getByRole('textbox', { name: 'Operator or identifier...' }),
      {
        target: { value: 'nobody' },
      },
    );
    expect(
      await screen.findByText('No matches on this page'),
    ).toBeInTheDocument();
  });
});
