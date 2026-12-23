import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileApi } from '../../services/profile.service';
import { useAuthStore } from '../../stores/authStore';
import AuthGuard from './AuthGuard';
import GuestGuard from './GuestGuard';

vi.mock('../../services/profile.service', () => ({
  profileApi: { getMyProfile: vi.fn() },
}));
vi.mock('../../services/auth.service', () => ({
  authApi: { logout: vi.fn() },
}));

// The sign-in page, as the guards see it: where it was opened with.
function LoginPage() {
  const { search } = useLocation();
  return (
    <GuestGuard>
      <div>Login page</div>
      <output data-testid="login-search">{search}</output>
    </GuestGuard>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/accounts/login" element={<LoginPage />} />
        <Route path="/onboarding" element={<div>Onboarding page</div>} />
        <Route
          path="/feed"
          element={
            <AuthGuard>
              <div>Private feed</div>
            </AuthGuard>
          }
        />
        <Route
          path="/p/:id"
          element={
            <AuthGuard>
              <div>A post</div>
            </AuthGuard>
          }
        />
        <Route
          path="/:username"
          element={
            <AuthGuard>
              <div>A profile</div>
            </AuthGuard>
          }
        />
        <Route
          path="/signup"
          element={
            <GuestGuard>
              <div>Sign-up form</div>
            </GuestGuard>
          }
        />
        <Route path="/" element={<div>Home</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const profile = (isOnboarded: boolean, emailConfirmed?: boolean) => ({
  id: 'p1',
  username: 'ana',
  emailConfirmed,
  user: { settings: { isOnboarded } },
});

const realCheckSession = useAuthStore.getState().checkSession;

describe('AuthGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      checkSession: realCheckSession,
      profile: null,
      isAuthenticated: false,
      isSessionChecked: false,
      isCheckingSession: false,
    });
  });

  it('sends a visitor to sign in', async () => {
    renderAt('/feed');

    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(profileApi.getMyProfile).not.toHaveBeenCalled();
  });

  // Content asks for an account; the visitor signs in and is back on what
  // they opened.
  it.each([
    ['/p/post-1', '?next=%2Fp%2Fpost-1', 'A post'],
    ['/ana?tab=tagged', '?next=%2Fana%3Ftab%3Dtagged', 'A profile'],
  ])(
    'sends a visitor who opens %s to sign in, and back there after',
    async (path, search, content) => {
      renderAt(path);

      expect(await screen.findByText('Login page')).toBeInTheDocument();
      expect(screen.getByTestId('login-search')).toHaveTextContent(search);
      expect(screen.queryByText(content)).not.toBeInTheDocument();

      // Signing in (Login sets the session; the session is then confirmed).
      act(() => {
        useAuthStore.setState({
          isAuthenticated: true,
          isSessionChecked: true,
          profile: profile(true) as never,
        });
      });

      expect(await screen.findByText(content)).toBeInTheDocument();
      expect(screen.queryByText('Login page')).not.toBeInTheDocument();
    },
  );

  it('carries the address of any page it asks an account for', async () => {
    renderAt('/feed');
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(screen.getByTestId('login-search')).toHaveTextContent(
      '?next=%2Ffeed',
    );
  });

  it('shows nothing private until the server confirms a remembered session', async () => {
    let confirm: (value: unknown) => void = () => {};
    vi.mocked(profileApi.getMyProfile).mockReturnValue(
      new Promise((resolve) => {
        confirm = resolve;
      }) as never,
    );
    useAuthStore.setState({
      isAuthenticated: true,
      profile: profile(true) as never,
    });

    renderAt('/feed');

    expect(screen.queryByText('Private feed')).not.toBeInTheDocument();
    confirm({ data: profile(true) });
    expect(await screen.findByText('Private feed')).toBeInTheDocument();
  });

  it('does not render private content before the session check has started', () => {
    useAuthStore.setState({
      isAuthenticated: true,
      profile: profile(true) as never,
      checkSession: vi.fn(async () => {}),
    });

    renderAt('/feed');

    expect(screen.queryByText('Private feed')).not.toBeInTheDocument();
  });

  it('signs out a remembered session the server no longer accepts', async () => {
    vi.mocked(profileApi.getMyProfile).mockRejectedValue(
      Object.assign(new Error('401'), { status: 401 }),
    );
    useAuthStore.setState({
      isAuthenticated: true,
      profile: profile(true) as never,
    });

    renderAt('/feed');

    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(screen.queryByText('Private feed')).not.toBeInTheDocument();
    expect(useAuthStore.getState().profile).toBeNull();
  });

  it('sends an account that has not finished onboarding there first', async () => {
    useAuthStore.setState({
      isAuthenticated: true,
      isSessionChecked: true,
      profile: profile(false) as never,
    });

    renderAt('/feed');

    expect(await screen.findByText('Onboarding page')).toBeInTheDocument();
  });

  it('lets an account whose email is not verified in, without onboarding', async () => {
    useAuthStore.setState({
      isAuthenticated: true,
      isSessionChecked: true,
      profile: profile(false, false) as never,
    });

    renderAt('/feed');

    expect(await screen.findByText('Private feed')).toBeInTheDocument();
    expect(screen.queryByText('Onboarding page')).not.toBeInTheDocument();
  });
});

describe('GuestGuard', () => {
  it('shows sign-up to a visitor', () => {
    useAuthStore.setState({ isAuthenticated: false });
    renderAt('/signup');
    expect(screen.getByText('Sign-up form')).toBeInTheDocument();
  });

  it('sends a signed-in account home', async () => {
    useAuthStore.setState({ isAuthenticated: true, isSessionChecked: true });
    renderAt('/signup');
    await waitFor(() => expect(screen.getByText('Home')).toBeInTheDocument());
  });

  // An address that only becomes another site once normalised must not
  // reach the router, which throws on it.
  it.each([
    '%2F.%2F%2Fevil.example',
    '%2F%252e%2F%2Fevil.example',
    '%2Fa%2F..%2F%2Fevil.example',
  ])('sends a signed-in account home, not to next=%s', async (next) => {
    useAuthStore.setState({ isAuthenticated: true, isSessionChecked: true });
    renderAt(`/accounts/login?next=${next}`);
    await waitFor(() => expect(screen.getByText('Home')).toBeInTheDocument());
  });
});
