import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { expect, it, vi } from 'vitest';
import { followsApi } from '../../services';
import { renderWithProviders } from '../../test/test-utils';
import type { SuggestedUser } from '../../types';
import { SuggestedUserCard } from './SuggestedUserCard';

vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('../../services', () => ({ followsApi: { follow: vi.fn() } }));

it('tells the other screens what following a suggestion led to', async () => {
  const requested = { data: { following: false, status: 'PENDING' } };
  vi.mocked(followsApi.follow).mockResolvedValue(requested as never);
  const { queryClient } = renderWithProviders(
    <SuggestedUserCard
      user={{ id: 'p1', username: 'ana' } as unknown as SuggestedUser}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Follow' }));

  await waitFor(() =>
    expect(queryClient.getQueryData(['follow', 'ana'])).toEqual(requested),
  );
});

it('says why a follow could not be done, and keeps the suggestion', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(followsApi.follow).mockRejectedValue({
    status: 403,
    data: { message: 'EMAIL_NOT_VERIFIED' },
  });
  renderWithProviders(
    <SuggestedUserCard
      user={{ id: 'p1', username: 'ana' } as unknown as SuggestedUser}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Follow' }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Verify your email to do this.'),
  );
  expect(screen.getByRole('button', { name: 'Follow' })).toBeEnabled();
});
