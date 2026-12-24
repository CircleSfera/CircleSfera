import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignupCTA } from '../components/marketing/SignupCTA';
import { authApi } from '../services/auth.service';
import { renderWithProviders } from '../test/test-utils';

vi.mock('../services/auth.service', () => ({
  authApi: { registration: vi.fn() },
}));

const registration = vi.mocked(authApi.registration);
const wayIn = () => screen.getByRole('link');

describe('the way in of the public pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['accounts can be created', { open: true }],
    ['the server says nothing of it', {}],
  ])('is the sign-up when %s', async (_when, data) => {
    registration.mockResolvedValue({ data } as never);
    renderWithProviders(<SignupCTA>Sign up now</SignupCTA>);
    const link = screen.getByRole('link', { name: 'Sign up now' });
    expect(link).toHaveClass('invisible');
    await waitFor(() => expect(link).not.toHaveClass('invisible'));
    expect(link).toHaveAttribute('href', '/accounts/signup');
  });

  it('is the sign-up when the server cannot say', async () => {
    registration.mockRejectedValue(new Error('offline'));
    renderWithProviders(<SignupCTA>Sign up now</SignupCTA>);
    const link = screen.getByRole('link', { name: 'Sign up now' });
    await waitFor(() => expect(link).not.toHaveClass('invisible'));
    expect(link).toHaveAttribute('href', '/accounts/signup');
  });
});

describe('the way in while no account can be created', () => {
  it('stays the Waitlist when a later answer does not come', async () => {
    registration.mockResolvedValueOnce({ data: { open: false } } as never);
    const { queryClient } = renderWithProviders(
      <SignupCTA>Create account</SignupCTA>,
    );
    await waitFor(() => expect(wayIn()).toHaveTextContent('Join the Waitlist'));

    registration.mockRejectedValue(new Error('offline'));
    await act(() => queryClient.refetchQueries());
    expect(registration).toHaveBeenCalledTimes(2);
    expect(wayIn()).toHaveTextContent('Join the Waitlist');
  });

  it('is the Waitlist, at the top of the front page', async () => {
    registration.mockResolvedValue({ data: { open: false } } as never);
    renderWithProviders(<SignupCTA>Create account</SignupCTA>);
    await waitFor(() => expect(wayIn()).toHaveTextContent('Join the Waitlist'));
    expect(wayIn()).toHaveAttribute('href', '/');

    const scrollTo = vi.spyOn(window, 'scrollTo').mockReturnValue(undefined);
    fireEvent.click(wayIn());
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockRestore();
  });
});
