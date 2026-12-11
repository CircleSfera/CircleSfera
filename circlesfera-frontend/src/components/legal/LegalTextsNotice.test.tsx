import { LEGAL_TEXTS_VERSION } from '@circlesfera/shared';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileApi } from '../../services';
import { legalNoticeApi } from '../../services/legalNotice.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import { persistCookieConsent } from '../../utils/cookieConsent';
import LegalTextsNotice from './LegalTextsNotice';

vi.mock('../../services/legalNotice.service', () => ({
  legalNoticeApi: { markSeen: vi.fn() },
}));

// The own profile as the API returns it, with the version the person was
// last told about; a team member's session carries no account.
function ownProfile(account: { legalNoticeSeenVersion: string | null } | null) {
  vi.spyOn(profileApi, 'getMyProfile').mockResolvedValue({
    data: {
      id: 'p1',
      username: 'ana',
      ...(account && {
        user: { id: 'u1', createdAt: '2026-01-01', ...account },
      }),
    },
  } as never);
}

const title = /We have updated the Privacy Policy and the Terms/;

describe('LegalTextsNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    persistCookieConsent(false);
    useAuthStore.setState({ isAuthenticated: true });
    vi.mocked(legalNoticeApi.markSeen).mockResolvedValue({
      legalNoticeSeenVersion: LEGAL_TEXTS_VERSION,
    });
  });

  it('tells a person who has not seen these texts, with their date and the way to both', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'We have updated the Privacy Policy and the Terms (December 5, 2026)',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Privacy Policy' }),
    ).toHaveAttribute('href', '/privacy');
    expect(
      screen.getByRole('link', { name: 'Terms of Service' }),
    ).toHaveAttribute('href', '/terms');
  });

  it('says it in Spanish with the date in Spanish', async () => {
    ownProfile({ legalNoticeSeenVersion: '2026-01-01' });
    renderWithProviders(<LegalTextsNotice />, { lng: 'es' });

    expect(
      await screen.findByRole('heading', {
        name: 'Hemos actualizado la Política de Privacidad y los Términos (5 de diciembre de 2026)',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Entendido' }),
    ).toBeInTheDocument();
  });

  it('shows nothing to a person who has seen the texts in force', async () => {
    ownProfile({ legalNoticeSeenVersion: LEGAL_TEXTS_VERSION });
    renderWithProviders(<LegalTextsNotice />);

    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });

  it('shows nothing signed out, nor in a team member session', async () => {
    useAuthStore.setState({ isAuthenticated: false });
    ownProfile({ legalNoticeSeenVersion: null });
    const { unmount } = renderWithProviders(<LegalTextsNotice />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
    expect(profileApi.getMyProfile).not.toHaveBeenCalled();
    unmount();

    useAuthStore.setState({ isAuthenticated: true });
    ownProfile(null);
    renderWithProviders(<LegalTextsNotice />);
    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });

  it('goes at "Got it" and records the texts as seen', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />);

    await userEvent.click(
      await screen.findByRole('button', { name: 'Got it' }),
    );

    expect(screen.queryByText(title)).not.toBeInTheDocument();
    expect(legalNoticeApi.markSeen).toHaveBeenCalledTimes(1);
  });

  it('comes back when "Got it" could not be recorded, so it can be said again', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    vi.mocked(legalNoticeApi.markSeen).mockRejectedValueOnce(
      new Error('offline'),
    );
    renderWithProviders(<LegalTextsNotice />);

    await userEvent.click(
      await screen.findByRole('button', { name: 'Got it' }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Got it' }),
    );

    await waitFor(() =>
      expect(screen.queryByText(title)).not.toBeInTheDocument(),
    );
    expect(legalNoticeApi.markSeen).toHaveBeenCalledTimes(2);
  });

  it('goes when the person opens one of the texts, and records them as seen', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />);

    await userEvent.click(
      await screen.findByRole('link', { name: 'Terms of Service' }),
    );

    expect(screen.queryByText(title)).not.toBeInTheDocument();
    expect(legalNoticeApi.markSeen).toHaveBeenCalledTimes(1);
  });

  it('waits for the cookie banner, which sits in the same place, to be answered', async () => {
    localStorage.clear();
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />);

    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();

    act(() => {
      persistCookieConsent(true);
    });
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it('is not drawn over the legal pages', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />, {
      routerProps: { initialEntries: ['/privacy'] },
    });

    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });
});
