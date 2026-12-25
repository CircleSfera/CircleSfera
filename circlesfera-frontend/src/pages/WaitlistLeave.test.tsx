import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitlistApi } from '../services/waitlist.service';
import { renderWithProviders } from '../test/test-utils';
import WaitlistLeave from './WaitlistLeave';

vi.mock('../services/waitlist.service', () => ({
  waitlistApi: { leave: vi.fn() },
}));

const open = (url: string) =>
  renderWithProviders(<WaitlistLeave />, {
    routerProps: { initialEntries: [url] },
  });
const button = () => screen.queryByRole('button', { name: 'Leave' });

describe('WaitlistLeave', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('waits for the button, then leaves with the token of the link', async () => {
    vi.mocked(waitlistApi.leave).mockResolvedValue({} as never);
    open('/waitlist/leave?token=abc.def');

    expect(waitlistApi.leave).not.toHaveBeenCalled();
    fireEvent.click(button() as HTMLElement);

    expect(
      await screen.findByRole('heading', {
        name: 'You are no longer on the Waitlist',
      }),
    ).toBeInTheDocument();
    expect(waitlistApi.leave).toHaveBeenCalledWith('abc.def');
  });

  it('says how to leave when the link does not work', async () => {
    vi.mocked(waitlistApi.leave).mockRejectedValue(new Error('400'));
    open('/waitlist/leave?token=forged');
    fireEvent.click(button() as HTMLElement);

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'legal@circlesfera.com',
      ),
    );
  });

  it('offers no button without a token', () => {
    open('/waitlist/leave');
    expect(button()).toBeNull();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
