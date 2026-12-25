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
const state = (open: boolean, waiting: number, next = waiting) =>
  api.getWaitlistOpening.mockResolvedValue({
    data: { open, waiting, next },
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

  it('has no button while accounts cannot be created', async () => {
    state(false, 3);
    renderWithProviders(<WaitlistOpening />);
    expect(await screen.findByText(/Sign-ups are closed/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is not there once everyone knows', async () => {
    state(true, 0);
    const { container } = renderWithProviders(<WaitlistOpening />);
    await waitFor(() => expect(api.getWaitlistOpening).toHaveBeenCalled());
    expect(within(container).queryByText(/create their account/)).toBeNull();
  });

  it('says how many it writes to, and writes only once confirmed', async () => {
    state(true, 250, 200);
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
    expect(api.tellWaitlistOpen).toHaveBeenCalledTimes(1);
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
