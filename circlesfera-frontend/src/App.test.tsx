import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import {
  FeaturePhones,
  GuestAppChrome,
  LandingCta,
  LandingHero,
  LandingPrinciples,
} from './components/marketing';
import FeaturesPage from './pages/FeaturesPage';
import PrinciplesPage from './pages/PrinciplesPage';
import { useAuthStore } from './stores/authStore';
import { renderWithProviders } from './test/test-utils';

vi.mock('./stores/useExperimentStore', () => ({
  useExperimentStore: (
    selector: (state: {
      flags: Record<string, boolean>;
      isLoaded: boolean;
      fetchFlags: () => Promise<void>;
      setFlags: (flags: Record<string, boolean>) => void;
    }) => unknown,
  ) =>
    selector({
      flags: {},
      isLoaded: true,
      fetchFlags: vi.fn().mockResolvedValue(undefined),
      setFlags: vi.fn(),
    }),
}));

const keepAlive = vi.hoisted(() => vi.fn());
vi.mock('./hooks/useSessionKeepAlive', () => ({
  useSessionKeepAlive: keepAlive,
}));

describe('Session kept fresh', () => {
  afterEach(() => {
    useAuthStore.setState({
      isAuthenticated: false,
      isSessionChecked: false,
      profile: null,
    });
  });

  it('only while a participant is signed in and the session was checked', () => {
    keepAlive.mockClear();
    const { unmount } = renderWithProviders(<App />);
    expect(keepAlive).toHaveBeenCalled();
    expect(keepAlive).not.toHaveBeenCalledWith(true);
    unmount();

    keepAlive.mockClear();
    useAuthStore.setState({ isAuthenticated: true, isSessionChecked: false });
    const second = renderWithProviders(<App />);
    expect(keepAlive).not.toHaveBeenCalledWith(true);
    second.unmount();

    keepAlive.mockClear();
    useAuthStore.setState({ isAuthenticated: true, isSessionChecked: true });
    renderWithProviders(<App />, {
      routerProps: { initialEntries: ['/terms'] },
    });
    expect(keepAlive).toHaveBeenLastCalledWith(true);
  });
});

describe('App Smoke Test', () => {
  it('renders without crashing', async () => {
    const { i18n } = renderWithProviders(<App />);
    expect(
      screen.getAllByText(i18n!.t('landing.nav.log_in'))[0],
    ).toBeInTheDocument();
  });
});

describe('Landing product surface', () => {
  it('hero shows headline and links to signup and login', () => {
    const { i18n } = renderWithProviders(<LandingHero />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      i18n!.t('landing.hero.title'),
    );
    expect(
      screen.getByRole('link', { name: i18n!.t('landing.hero.get_started') }),
    ).toHaveAttribute('href', '/accounts/signup');
    expect(
      screen.getByRole('link', { name: i18n!.t('landing.hero.log_in') }),
    ).toHaveAttribute('href', '/accounts/login');
  });

  it('hero renders real copy, not i18n keys', () => {
    renderWithProviders(<LandingHero />);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/landing\.hero\./)).not.toBeInTheDocument();
  });

  it('makes its three promises under one heading', () => {
    const { i18n } = renderWithProviders(<LandingPrinciples />);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      i18n!.t('landing.promises.title'),
    );
    expect(
      screen
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(
      ['reach', 'appeal', 'leave'].map((key) =>
        i18n!.t(`landing.promises.${key}.title`),
      ),
    );
  });

  it('shows the five parts of the app, each linking to its page', () => {
    renderWithProviders(<FeaturePhones />);
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
    ).toEqual([
      '/features/feed',
      '/features/frames',
      '/features/direct',
      '/features/live',
      '/features/creator',
    ]);
  });

  it('the features page says of each part what can be done, and links to it', () => {
    const { i18n } = renderWithProviders(<FeaturesPage />);
    const learnMore = i18n!.t('landing.chapters.learn_more');
    const links = screen
      .getAllByRole('link', { name: new RegExp(`^${learnMore}: `) })
      .map((link) => link.getAttribute('href'));
    expect(links).toEqual([
      '/features/feed',
      '/features/frames',
      '/features/direct',
      '/features/live',
      '/features/creator',
    ]);
  });

  it('the principles page says where in the app each promise is seen', () => {
    const { i18n } = renderWithProviders(<PrinciplesPage />);
    for (const key of [
      'control',
      'transparency',
      'no_suppression',
      'moderation',
      'data',
    ]) {
      expect(
        screen.getByRole('heading', {
          name: i18n!.t(`landing.principles.items.${key}.title`),
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(i18n!.t(`landing.principles.items.${key}.where`)),
      ).toBeInTheDocument();
    }
  });

  it('closing block links to signup', () => {
    const { i18n } = renderWithProviders(<LandingCta />);
    expect(
      screen.getByRole('link', { name: i18n!.t('landing.cta.button') }),
    ).toHaveAttribute('href', '/accounts/signup');
  });
});

describe('Guest chrome', () => {
  it('exposes login, signup, and primary destinations', () => {
    const { i18n } = renderWithProviders(<GuestAppChrome />);
    expect(screen.getByRole('link', { name: 'CircleSfera' })).toHaveAttribute(
      'href',
      '/',
    );
    expect(
      screen.getByRole('link', { name: i18n!.t('landing.nav.log_in') }),
    ).toHaveAttribute('href', '/accounts/login');
    expect(
      screen.getByRole('link', { name: i18n!.t('landing.nav.sign_up') }),
    ).toHaveAttribute('href', '/accounts/signup');
  });
});
