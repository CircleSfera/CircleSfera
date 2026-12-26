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

const title = /We have updated the Privacy Policy, the Terms and/;

describe('LegalTextsNotice', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    // The texts of this version are in force; the announcement before that
    // day is tested on its own below.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-20T00:00:00Z'));
    vi.clearAllMocks();
    localStorage.clear();
    persistCookieConsent(false);
    useAuthStore.setState({ isAuthenticated: true });
    vi.mocked(legalNoticeApi.markSeen).mockResolvedValue({
      legalNoticeSeenVersion: LEGAL_TEXTS_VERSION,
      legalNoticeSeen: LEGAL_NOTICE_SEEN,
    });
  });

  it('tells a person who has not seen these texts, with their date and the way to each', async () => {
    ownProfile({ legalNoticeSeenVersion: null });
    renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'We have updated the Privacy Policy, the Terms and the Community Guidelines (January 20, 2027)',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute(
      'href',
      '/terms',
    );
    expect(screen.getByRole('link', { name: 'Guidelines' })).toHaveAttribute(
      'href',
      '/guidelines',
    );
    expect(
      screen.getByText(/^The changes are about teams on Business profiles/),
    ).toBeInTheDocument();
  });

  // The notice records the current version as seen, whoever reads it: what
  // changed in the one before has to be in it for who was not told of it.
  it.each([
    [null, true],
    ['2026-12-05', true],
    ['2026-12-27', true],
    ['2026-12-27#2', true],
    ['2026-12-27#3', false],
  ])(
    'tells who recorded %s what changed, before and after the day',
    async (recorded, both) => {
      const about = both
        ? 'The changes are about teams on Business profiles, what search engines show, the recording of lives, how ads work and what you can choose.'
        : 'The changes explain how ads work and what you can choose.';
      for (const day of ['2027-01-05T10:00:00Z', '2027-02-05T10:00:00Z']) {
        vi.setSystemTime(new Date(day));
        ownProfile({ legalNoticeSeenVersion: recorded });
        const { unmount } = renderWithProviders(<LegalTextsNotice />);
        expect(await screen.findByText(about)).toBeInTheDocument();
        unmount();
      }
    },
  );

  it('says it in Spanish with the date in Spanish', async () => {
    ownProfile({ legalNoticeSeenVersion: '2026-01-01' });
    renderWithProviders(<LegalTextsNotice />, { lng: 'es' });

    expect(
      await screen.findByRole('heading', {
        name: 'Hemos actualizado la Política de Privacidad, los Términos y las Normas de la Comunidad (20 de enero de 2027)',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Entendido' }),
    ).toBeInTheDocument();
  });

  // The change is announced in the app at least 15 days before it is in
  // force, to everyone told of the texts in force or of earlier ones.
  it('before the day the texts are in force, says the day the texts change, what it is about and the way to each', async () => {
    vi.setSystemTime(new Date('2027-01-19T23:59:00Z'));
    ownProfile({ legalNoticeSeenVersion: '2026-12-27#3' });
    renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'The Privacy Policy, the Terms and the Community Guidelines change on January 20, 2027',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute(
      'href',
      '/terms',
    );
    expect(screen.getByRole('link', { name: 'Guidelines' })).toHaveAttribute(
      'href',
      '/guidelines',
    );
    expect(
      screen.getByText(
        'The changes explain how ads work and what you can choose.',
      ),
    ).toBeInTheDocument();
  });

  it('announces it in Spanish with the date in Spanish', async () => {
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'));
    ownProfile({ legalNoticeSeenVersion: '2026-12-27#3' });
    renderWithProviders(<LegalTextsNotice />, { lng: 'es' });

    expect(
      await screen.findByRole('heading', {
        name: 'La Política de Privacidad, los Términos y las Normas de la Comunidad cambian el 20 de enero de 2027',
      }),
    ).toBeInTheDocument();
  });

  // A person not told of the texts in force (null, an older version, or an
  // earlier notice of them that said less): "Got it" records the current version, so the announcement must
  // carry that change too, or it would never be told.
  it('before the day, tells a person not told of the texts in force of both changes', async () => {
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    ownProfile({ legalNoticeSeenVersion: null });
    const { unmount } = renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', {
        name: 'We have updated the Privacy Policy and the Terms (December 27, 2026), and they change again on January 20, 2027, together with the Community Guidelines',
      }),
    ).toBeInTheDocument();
    unmount();

    ownProfile({ legalNoticeSeenVersion: '2026-01-01' });
    renderWithProviders(<LegalTextsNotice />, { lng: 'es' });
    expect(
      await screen.findByRole('heading', {
        name: 'Hemos actualizado la Política de Privacidad y los Términos (27 de diciembre de 2026), y vuelven a cambiar el 20 de enero de 2027, junto con las Normas de la Comunidad',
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

  // An earlier notice of the version in force told only part of it, and was
  // recorded as the version alone.
  it('before the day, tells a person who saw only that earlier notice of both changes', async () => {
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    ownProfile({ legalNoticeSeenVersion: '2026-12-27' });
    renderWithProviders(<LegalTextsNotice />);

    expect(
      await screen.findByRole('heading', { name: /and they change again on/ }),
    ).toBeInTheDocument();
  });

  it('goes by the version alone with an API that sends nothing else', async () => {
    ownProfile({ legalNoticeSeenVersion: LEGAL_NOTICE_SEEN }, 'old');
    const { unmount } = renderWithProviders(<LegalTextsNotice />);
    await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
    unmount();

    ownProfile({ legalNoticeSeenVersion: '2026-12-27' }, 'old');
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

  // An app not updated, or one that went back a version.
  it('shows nothing to a person told of later texts than those of this app', async () => {
    for (const server of ['current', 'old'] as const) {
      ownProfile({ legalNoticeSeenVersion: '2031-06-01#2' }, server);
      const { unmount } = renderWithProviders(<LegalTextsNotice />);

      await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
      await act(() => Promise.resolve());
      expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
      unmount();
    }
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

    await userEvent.click(await screen.findByRole('link', { name: 'Terms' }));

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

  it.each(['/create', '/live/broadcast', '/pricing', '/direct/inbox/t/c1'])(
    'waits while something is being done, as on %s',
    async (path) => {
      ownProfile({ legalNoticeSeenVersion: null });
      renderWithProviders(<LegalTextsNotice />, {
        routerProps: { initialEntries: [path] },
      });

      await waitFor(() => expect(profileApi.getMyProfile).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByText(title)).not.toBeInTheDocument();
    },
  );
});
