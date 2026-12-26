import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { renderWithProviders } from '../../test/test-utils';
import WaitlistOpening from './WaitlistOpening';

vi.mock('../../services/admin.service', () => ({
  adminApi: { getWaitlistOpening: vi.fn(), tellWaitlistOpen: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const api = vi.mocked(adminApi);
const state = (open: boolean, waiting: number) =>
  api.getWaitlistOpening.mockResolvedValue({
    data: { open, waiting },
  } as never);
const tellThem = async () => {
  renderWithProviders(<WaitlistOpening />);
  fireEvent.click(await screen.findByRole('button', { name: 'Tell them' }));
  return screen.findByRole('dialog');
};

describe('WaitlistOpening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('invites a few before everyone while sign-ups are closed, or as many as chosen', async () => {
    state(false, 130);
    api.tellWaitlistOpen.mockResolvedValue({
      data: { told: 50, failed: false, waiting: 80 },
    } as never);
    renderWithProviders(<WaitlistOpening />);
    const sizes = await screen.findByRole('group', { name: 'How many people' });
    expect(
      within(sizes)
        .getAllByRole('button')
        .map((size) => size.textContent),
    ).toEqual(['10', '50', '130']);

    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    let dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('to the 10 people');
    expect(dialog).toHaveTextContent('Each link creates one account');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(sizes).getByRole('button', { name: '50' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.tellWaitlistOpen).toHaveBeenCalledWith(50));
  });

  it('offers no size to choose when everyone fits in the smallest', async () => {
    state(false, 7);
    renderWithProviders(<WaitlistOpening />);
    expect(
      await screen.findByRole('button', { name: 'Invite' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('says that it could not be asked, and asks again', async () => {
    api.getWaitlistOpening.mockRejectedValueOnce(new Error('500'));
    renderWithProviders(<WaitlistOpening />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/still waiting/);

    let answer = (_: unknown) => {};
    api.getWaitlistOpening.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    const retry = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    // Still there while it is asked again.
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
    expect(retry).toBeInTheDocument();
    answer({ data: { open: false, waiting: 7 } });
    expect(
      await screen.findByRole('button', { name: 'Invite' }),
    ).toBeInTheDocument();
  });

  it('is not there once everyone knows', async () => {
    state(true, 0);
    const { container } = renderWithProviders(<WaitlistOpening />);
    await waitFor(() => expect(api.getWaitlistOpening).toHaveBeenCalled());
    expect(within(container).queryByText(/create their account/)).toBeNull();
  });

  it('says how many it writes to, and writes only once confirmed', async () => {
    state(true, 250);
    api.tellWaitlistOpen.mockResolvedValue({
      data: { told: 200, failed: false, waiting: 50 },
    } as never);
    const dialog = await tellThem();
    expect(dialog).toHaveTextContent('200');
    expect(dialog).toHaveTextContent('50');
    expect(api.tellWaitlistOpen).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('200 people told'),
    );
    expect(api.tellWaitlistOpen).toHaveBeenCalledExactlyOnceWith(200);
    // How many are left is asked again.
    await waitFor(() =>
      expect(api.getWaitlistOpening).toHaveBeenCalledTimes(2),
    );
  });

  it.each([
    [
      'stops halfway',
      () => Promise.resolve({ data: { told: 1, failed: true } }),
    ],
    ['fails', () => Promise.reject(new Error('500'))],
  ])('says so when it %s', async (_what, answer) => {
    state(true, 2);
    api.tellWaitlistOpen.mockImplementation(answer as never);
    const dialog = await tellThem();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.success).not.toHaveBeenCalled();
  });
});
