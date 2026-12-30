import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi, profileApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import VerifyEmail from './VerifyEmail';

vi.mock('../services', () => ({
  authApi: { verifyEmail: vi.fn(), resendVerification: vi.fn() },
  profileApi: { getMyProfile: vi.fn() },
}));
vi.mock('../layouts/LayoutWrapper', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function renderVerify() {
  return renderWithProviders(<VerifyEmail />, {
    routerProps: { initialEntries: ['/verify-email?token=abc'] },
  });
}

describe('VerifyEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authApi.verifyEmail).mockResolvedValue({} as never);
  });

  it('reloads the profile of a signed-in account, so onboarding is offered', async () => {
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1', username: 'ana', emailConfirmed: true },
    } as never);
    useAuthStore.setState({
      isAuthenticated: true,
      profile: { id: 'p1', username: 'ana', emailConfirmed: false } as never,
    });
    const { i18n } = renderVerify();

    expect(
      await screen.findByText(i18n!.t('auth.verify.success')),
    ).toBeInTheDocument();
    expect(authApi.verifyEmail).toHaveBeenCalledWith('abc');
    await waitFor(() =>
      expect(useAuthStore.getState().profile?.emailConfirmed).toBe(true),
    );
  });

  it('still says the email is verified when the profile cannot be reloaded', async () => {
    vi.mocked(profileApi.getMyProfile).mockRejectedValue(new Error('down'));
    useAuthStore.setState({ isAuthenticated: true, profile: null });
    const { i18n } = renderVerify();

    expect(
      await screen.findByText(i18n!.t('auth.verify.success')),
    ).toBeInTheDocument();
  });

  it('loads no profile for a visitor who is not signed in', async () => {
    useAuthStore.setState({ isAuthenticated: false, profile: null });
    const { i18n } = renderVerify();

    expect(
      await screen.findByText(i18n!.t('auth.verify.success')),
    ).toBeInTheDocument();
    expect(profileApi.getMyProfile).not.toHaveBeenCalled();
  });

  describe('with a link that no longer works', () => {
    beforeEach(() => {
      vi.mocked(authApi.verifyEmail).mockRejectedValue(
        Object.assign(new Error('old'), {
          status: 400,
          data: { errorCode: 'VERIFICATION_LINK_INVALID' },
        }),
      );
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        data: { id: 'p1', username: 'ana', emailConfirmed: false },
      } as never);
    });

    it('sends another to whoever is signed in, from the same page', async () => {
      vi.mocked(authApi.resendVerification).mockResolvedValue({
        data: { message: 'sent', sent: true },
      } as never);
      useAuthStore.setState({ isAuthenticated: true, profile: null });
      const { i18n } = renderVerify();

      expect(
        await screen.findByText(i18n!.t('auth.verify.link_old')),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: i18n!.t('auth.verify.enter') }),
      ).toHaveAttribute('href', '/');
      const another = screen.getByRole('button', {
        name: i18n!.t('auth.verify.send_another'),
      });
      fireEvent.click(another);
      expect(
        await screen.findByText(i18n!.t('auth.verify.sent_title')),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(i18n!.t('auth.verify.link_old')),
      ).not.toBeInTheDocument();
      expect(authApi.resendVerification).toHaveBeenCalledTimes(1);
      expect(another).not.toBeInTheDocument();
    });

    it('says so when another cannot be sent, and it can be asked for again', async () => {
      vi.mocked(authApi.resendVerification).mockRejectedValue(
        Object.assign(new Error('refused'), { status: 400 }),
      );
      useAuthStore.setState({ isAuthenticated: true, profile: null });
      const { i18n } = renderVerify();

      const name = i18n!.t('auth.verify.send_another');
      fireEvent.click(await screen.findByRole('button', { name }));
      expect(
        await screen.findByText(i18n!.t('auth.verify.resend_error')),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name })).toBeEnabled();
    });

    it('says the email is already confirmed to whoever confirmed it before, and offers no other link', async () => {
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        data: { id: 'p1', username: 'ana', emailConfirmed: true },
      } as never);
      useAuthStore.setState({ isAuthenticated: true, profile: null });
      const { i18n } = renderVerify();

      expect(
        await screen.findByText(i18n!.t('auth.verify.already')),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {
          name: i18n!.t('auth.verify.send_another'),
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(i18n!.t('auth.verify.success_title')),
      ).not.toBeInTheDocument();
    });

    it('does not say it sent another when the email turns out to be confirmed', async () => {
      vi.mocked(profileApi.getMyProfile).mockRejectedValue(new Error('down'));
      vi.mocked(authApi.resendVerification).mockResolvedValue({
        data: { message: 'confirmed', sent: false },
      } as never);
      useAuthStore.setState({ isAuthenticated: true, profile: null });
      const { i18n } = renderVerify();

      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n!.t('auth.verify.send_another'),
        }),
      );
      expect(
        await screen.findByText(i18n!.t('auth.verify.already_title')),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(i18n!.t('auth.verify.sent_title')),
      ).not.toBeInTheDocument();
    });

    it('sends a member of a team to their own Profile, whatever the email of the team', async () => {
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        data: {
          id: 'p1',
          username: 'shop',
          emailConfirmed: true,
          memberRole: 'EDITOR',
        },
      } as never);
      useAuthStore.setState({ isAuthenticated: true, profile: null });
      const { i18n } = renderVerify();

      expect(
        await screen.findByText(i18n!.t('auth.verify.link_old_member')),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {
          name: i18n!.t('auth.verify.send_another'),
        }),
      ).not.toBeInTheDocument();
    });

    it('sends a visitor who is not signed in to sign in', async () => {
      useAuthStore.setState({ isAuthenticated: false, profile: null });
      const { i18n } = renderVerify();

      expect(
        await screen.findByRole('link', {
          name: i18n!.t('auth.verify.sign_in'),
        }),
      ).toHaveAttribute('href', '/accounts/login');
      expect(
        screen.getByText(i18n!.t('errors.codes.VERIFICATION_LINK_INVALID')),
      ).toBeInTheDocument();
    });
  });
});
