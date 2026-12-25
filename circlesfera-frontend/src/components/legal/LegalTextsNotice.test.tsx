import { LEGAL_NOTICE_SEEN, LEGAL_TEXTS_VERSION } from '@circlesfera/shared';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { profileApi } from '../../services';
import { legalNoticeApi } from '../../services/legalNotice.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import { persistCookieConsent } from '../../utils/cookieConsent';
import LegalTextsNotice from './LegalTextsNotice';

vi.mock('../../services/legalNotice.service', () => ({
  legalNoticeApi: { markSeen: vi.fn() },
}));

// The own profile as the API returns it, from what the person last recorded
// as seen: legalNoticeSeen is that value, legalNoticeSeenVersion its version
// alone (what app bundles from before the notice's revisions compare); a team
// member's session carries no account. `server: 'old'` answers as the API did
// before legalNoticeSeen existed.
function ownProfile(
  account: { legalNoticeSeenVersion: string | null } | null,
  server: 'current' | 'old' = 'current',
) {
  const recorded = account?.legalNoticeSeenVersion ?? null;
  vi.spyOn(profileApi, 'getMyProfile').mockResolvedValue({
    data: {
      id: 'p1',
      username: 'ana',
      ...(account && {
        user: {
          id: 'u1',
          createdAt: '2026-01-01',
          ...(server === 'current'
            ? {
                legalNoticeSeen: recorded,
                legalNoticeSeenVersion: recorded?.split('#')[0] ?? null,
              }
            : { legalNoticeSeenVersion: recorded }),
        },
      }),
    },
  } as never);
}

const title = /We have updated the Privacy Policy and the Terms/;

describe('LegalTextsNotice', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    // The texts of this version are in force; the announcement before that
    // day is tested on its own below.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
    vi.clearAllMocks();
    localStorage.clear();
    persistCookieConsent(false);
    useAuthStore.setState({ isAuthenticated: true });
    vi.mocked(legalNoticeApi.markSeen).mockResolvedValue({
      legalNoticeSeenVersion: LEGAL_TEXTS_VERSION,
      legalNoticeSeen: LEGAL_NOTICE_SEEN,
    });
  });

  it('tells a person who has not seen these texts, with their date and the way to both', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'We have updated the Privacy Policy and the Terms (December 27, 2026)',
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
        name: 'Hemos actualizado la Política de Privacidad y los Términos (27 de diciembre de 2026)',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Entendido' }),
    ).toBeInTheDocument();
  });

  // The change to the Terms is announced in the app 15 days before it is in
  // force, to everyone told of the texts of 5 December 2026 or earlier.
  it('before the day the texts are in force, says the day both texts change, with the way to both', async () => {
    vi.setSystemTime(new Date('2026-12-26T23:59:00Z'));
    ownProfile({ legalNoticeSeenVersion: '2026-12-05' });
    renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'The Privacy Policy and the Terms change on December 27, 2026',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Privacy Policy' }),
    ).toHaveAttribute('href', '/privacy');
    expect(
      screen.getByRole('link', { name: 'Terms of Service' }),
    ).toHaveAttribute('href', '/terms');
  });

  it('announces it in Spanish with the date in Spanish', async () => {
    vi.setSystemTime(new Date('2026-12-12T09:00:00Z'));
    ownProfile({ legalNoticeSeenVersion: '2026-12-05' });
    renderWithProviders(<LegalTextsNotice />, { lng: 'es' });

    expect(
      await screen.findByRole('heading', {
        name: 'La Política de Privacidad y los Términos cambian el 27 de diciembre de 2026',
      }),
    ).toBeInTheDocument();
  });

  // A person never told of the texts of 5 December 2026 (null, or an older
  // version): "Got it" records the current version, so the announcement must
  // carry that change too, or it would never be told.
  it('before the day, tells a person not told of the texts in force of both changes', async () => {
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    ownProfile({ legalNoticeSeenVersion: null });
    const { unmount } = renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'We have updated the Privacy Policy and the Terms (December 5, 2026), and they change again on December 27, 2026',
      }),
    ).toBeInTheDocument();
    unmount();

    ownProfile({ legalNoticeSeenVersion: '2026-01-01' });
    renderWithProviders(<LegalTextsNotice />, { lng: 'es' });
    expect(
      await screen.findByRole('heading', {
        name: 'Hemos actualizado la Política de Privacidad y los Términos (5 de diciembre de 2026), y vuelven a cambiar el 27 de diciembre de 2026',
      }),
    ).toBeInTheDocument();
  });

  it('shows nothing to a person who has seen the texts in force', async () => {
    ownProfile({ legalNoticeSeenVersion: LEGAL_NOTICE_SEEN });
    renderWithProviders(<LegalTextsNotice />);

    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });

  // An app not updated, or one that went back a version.
  it.each(['2027-01-20', '2027-01-20#2', '2031-06-01'])(
    'shows nothing to a person told of later texts than those of this app (%s)',
    async (later) => {
      for (const server of ['current', 'old'] as const) {
        ownProfile({ legalNoticeSeenVersion: later }, server);
        const { queryClient, unmount } = renderWithProviders(
          <LegalTextsNotice />,
        );

        await waitFor(() =>
          expect(queryClient.getQueryState(['myProfile'])?.status).toBe(
            'success',
          ),
        );
        await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
        unmount();
      }
    },
  );

  // An earlier notice of the texts of 27 December 2026 said only that the
  // Terms change; a person who saw it, recorded as the version alone and not
  // as LEGAL_NOTICE_SEEN, is told once more that both texts change.
  // So is one who saw the second, from before lives were recorded.
  it.each([LEGAL_TEXTS_VERSION, `${LEGAL_TEXTS_VERSION}#2`])(
    'tells again a person who saw an earlier notice of the same version, that both texts change (%s)',
    async (earlier) => {
      vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
      ownProfile({ legalNoticeSeenVersion: earlier });
      const { unmount } = renderWithProviders(<LegalTextsNotice />);

      expect(
        await screen.findByRole('heading', {
          name: 'The Privacy Policy and the Terms change on December 27, 2026',
        }),
      ).toBeInTheDocument();
      unmount();

      vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
      renderWithProviders(<LegalTextsNotice />);
      expect(
        await screen.findByRole('heading', { name: title }),
      ).toBeInTheDocument();
    },
  );

  it('compares what was recorded, not the version alone that older app bundles read', async () => {
    // Recorded '2026-12-27#3': the version alone ('2026-12-27') is what an
    // older bundle hides the notice on; this one goes by the whole record.
    ownProfile({ legalNoticeSeenVersion: LEGAL_NOTICE_SEEN });
    const { unmount } = renderWithProviders(<LegalTextsNotice />);
    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
    unmount();

    // An API from before the revisions sends the version alone: still told.
    ownProfile({ legalNoticeSeenVersion: LEGAL_TEXTS_VERSION }, 'old');
    renderWithProviders(<LegalTextsNotice />);
    expect(
      await screen.findByRole('heading', { name: title }),
    ).toBeInTheDocument();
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
