import { startAuthentication } from '@simplewebauthn/browser';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { i18n as I18nInstance } from 'i18next';
import { toast } from 'react-hot-toast';
import { useLocation } from 'react-router-dom';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { authApi, passkeyApi, profileApi } from '../services';
import { apiClient } from '../services/api';
import { renderWithProviders } from '../test/test-utils';
import { getVisitorId } from '../utils/visitorId';
import Login from './Login';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../services', () => ({
  authApi: { login: vi.fn() },
  profileApi: { getMyProfile: vi.fn() },
  passkeyApi: {
    getLoginOptions: vi.fn(),
    verifyLogin: vi.fn(),
  },
}));

vi.mock('../services/socketStore', () => ({
  useSocketStore: vi.fn(() => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    socket: null,
  })),
}));

// A signed-in page opens the live connection; here there is no server to
// reach.
vi.mock('../services/realtime.service', () => ({
  realtimeService: { connect: vi.fn(), disconnect: vi.fn() },
}));

vi.mock('../utils/visitorId', () => ({
  getVisitorId: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/api', () => ({
  apiClient: { post: vi.fn() },
}));

const registration = vi.hoisted(() => ({ open: true }));
vi.mock('../hooks/useRegistrationOpen', () => ({
  useRegistrationOpen: () => registration.open,
}));

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// Stands in for the security check: the button plays the solved challenge.
// Solved once, it stays so until the form draws another.
const answer = vi.hoisted(() => ({ token: 'captcha-token' }));
vi.mock('../components/auth/TurnstileWidget', async () => {
  const { useState } = await import('react');
  return {
    default: function Check({
      onToken,
    }: {
      onToken: (token: string | null) => void;
    }) {
      const [solved, setSolved] = useState(false);
      return (
        <button
          type="button"
          disabled={solved}
          onClick={() => {
            setSolved(true);
            onToken(answer.token);
          }}
        >
          solve security check
        </button>
      );
    },
  };
});

it('offers the Waitlist instead of an account while none can be created', () => {
  registration.open = false;
  onTestFinished(() => {
    registration.open = true;
  });
  const { i18n } = renderWithProviders(<Login />);
  expect(
    screen.getByRole('link', { name: i18n?.t('waitlist.cta') }),
  ).toHaveAttribute('href', expect.stringMatching(/^\/accounts\/signup/));
  expect(
    screen.queryByRole('link', { name: i18n?.t('auth.login.sign_up_link') }),
  ).toBeNull();
});

function fillAndSubmit(
  i18n: I18nInstance,
  identifier = 'user@example.com',
  password = 'password123',
) {
  fireEvent.change(
    screen.getByLabelText(i18n.t('auth.login.identifier_label')),
    {
      target: { value: identifier },
    },
  );
  fireEvent.change(screen.getByLabelText(i18n.t('auth.login.password_label')), {
    target: { value: password },
  });
  fireEvent.click(screen.getByTestId('login-submit-button'));
}

const BANNED_WITH_TOKEN = {
  response: {
    data: {
      message: 'ACCOUNT_BANNED',
      details: { appealToken: 'appeal-token-1' },
    },
  },
};

describe('Login Page Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNavigate.mockClear();
    vi.mocked(authApi.login).mockResolvedValue({ data: {} } as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: {
        id: 'profile-1',
        username: 'testuser',
        fullName: 'Test User',
      },
    } as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders login form correctly', () => {
    const { i18n } = renderWithProviders(<Login />);

    expect(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
    ).toBeInTheDocument();
    expect(screen.getByTestId('login-submit-button')).toBeInTheDocument();
    expect(
      screen.getByTitle(i18n!.t('auth.login.forgot_password')),
    ).toHaveAttribute('href', '/forgot-password');
  });

  it('offers support to whoever cannot sign in, suspended ones included', async () => {
    const { i18n } = renderWithProviders(<Login />);
    const supportLink = () =>
      screen.getByRole('link', {
        name: i18n!.t('auth.login.contact_support'),
      });

    expect(supportLink()).toHaveAttribute('href', '/support');
    expect(
      screen.getByText(i18n!.t('auth.login.cant_sign_in')),
    ).toBeInTheDocument();

    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: {
        status: 401,
        data: {
          message: 'ACCOUNT_SUSPENDED',
          errorCode: 'HTTP_EXCEPTION',
          details: { suspendedUntil: '2026-10-20T00:00:00.000Z' },
        },
      },
    });
    fillAndSubmit(i18n!);
    expect(
      await screen.findByText(/temporarily suspended/),
    ).toBeInTheDocument();
    expect(supportLink()).toHaveAttribute('href', '/support');
  });

  it('handles successful login via authApi and loads profile', async () => {
    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      {
        target: { value: 'test@example.com' },
      },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      {
        target: { value: 'password123' },
      },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(authApi.login).toHaveBeenCalledWith(
        expect.objectContaining({
          identifier: 'test@example.com',
          password: 'password123',
        }),
      );
    });

    await waitFor(() => {
      expect(profileApi.getMyProfile).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true });
    });
  });

  // A visitor sent to sign in from a post or a Profile goes back there; an
  // address of another site is never followed.
  describe('back to what the visitor opened', () => {
    it.each([
      ['/accounts/login?next=%2Fp%2Fpost-1', '/p/post-1'],
      ['/accounts/login?next=%2Fana%3Ftab%3Dtagged', '/ana?tab=tagged'],
      ['/accounts/login?next=https%3A%2F%2Fevil.example%2F', '/'],
      ['/accounts/login?next=%2F%2Fevil.example', '/'],
      ['/accounts/login?next=%2F.%2F%2Fevil.example', '/'],
      ['/accounts/login?next=%2F%252e%2F%2Fevil.example', '/'],
      ['/accounts/login?next=%2Fa%2F..%2F%2Fevil.example', '/'],
      ['/accounts/login', '/'],
    ])('from %s, signs in and opens %s', async (entry, target) => {
      const { i18n } = renderWithProviders(<Login />, {
        routerProps: { initialEntries: [entry] },
      });

      fillAndSubmit(i18n!);

      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith(target, { replace: true }),
      );
    });

    it('keeps the address when the visitor chooses to sign up instead', () => {
      const { i18n } = renderWithProviders(<Login />, {
        routerProps: { initialEntries: ['/accounts/login?next=%2Fp%2Fpost-1'] },
      });

      expect(
        screen.getByRole('link', { name: i18n!.t('auth.login.sign_up_link') }),
      ).toHaveAttribute('href', '/accounts/signup?next=%2Fp%2Fpost-1');
    });
  });

  it('displays error on failed login', async () => {
    // The shape the API client rejects with (see handleApiError).
    vi.mocked(authApi.login).mockRejectedValueOnce(
      Object.assign(new Error('Invalid credentials'), {
        status: 401,
        data: { message: 'Invalid credentials', errorCode: 'HTTP_EXCEPTION' },
      }),
    );

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      {
        target: { value: 'wrong@example.com' },
      },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      {
        target: { value: 'wrongpass' },
      },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    // The reader's language, never the server's English text.
    await waitFor(() => {
      expect(
        screen.getByText(i18n!.t('auth.login.default_error')),
      ).toBeInTheDocument();
    });
  });

  it.each(['SIGN_IN_REFUSED', 'TWO_FACTOR_NOT_CHECKED'])(
    'says why the sign-in was refused: %s',
    async (errorCode) => {
      vi.mocked(authApi.login).mockRejectedValueOnce(
        Object.assign(new Error('server text, never shown'), {
          status: 401,
          data: { errorCode },
        }),
      );
      const { i18n } = renderWithProviders(<Login />);

      fillAndSubmit(i18n!);

      expect(
        await screen.findByText(i18n!.t(`errors.codes.${errorCode}`)),
      ).toBeInTheDocument();
      expect(screen.queryByText(/server text/)).not.toBeInTheDocument();
    },
  );

  it('shows 2FA chrome from the catalog when required', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: { data: { message: '2FA_REQUIRED' } },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'user@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(
        screen.getByLabelText(i18n!.t('auth.login.2fa_code')),
      ).toBeInTheDocument();
    });
    expect(i18n!.t('auth.login.2fa_code')).toBe('Two-step verification code');
    expect(
      screen.getByText(i18n!.t('auth.login.2fa_hint')),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Código de la verificación en dos pasos'),
    ).not.toBeInTheDocument();
  });

  it('asks for a password reset instead of the raw error code when one is required', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: { data: { message: 'PASSWORD_RESET_REQUIRED' } },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'user@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(
        screen.getByText(i18n!.t('auth.login.password_reset_required')),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole('link', {
        name: i18n!.t('auth.login.password_reset_required_cta'),
      }),
    ).toHaveAttribute('href', '/forgot-password');
    expect(
      screen.queryByText('PASSWORD_RESET_REQUIRED'),
    ).not.toBeInTheDocument();
  });

  it('shows appeal chrome from the catalog when banned with token', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: {
        data: {
          message: 'ACCOUNT_BANNED',
          details: { appealToken: 'appeal-token-1' },
        },
      },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'banned@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(
        screen.getByText(i18n!.t('auth.login.banned_message')),
      ).toBeInTheDocument();
    });
    expect(i18n!.t('auth.login.submit_appeal')).toBe('Submit Appeal');
    expect(
      screen.getByLabelText(i18n!.t('auth.login.appeal_reason_label')),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: i18n!.t('auth.login.submit_appeal') }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Motivo de la apelación'),
    ).not.toBeInTheDocument();
  });

  it('shows the appeal form for a banned profile with the real API client error', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce(
      Object.assign(new Error('ACCOUNT_BANNED'), {
        status: 403,
        data: {
          message: 'ACCOUNT_BANNED',
          errorCode: 'ACCOUNT_BANNED',
          details: { appealToken: 'appeal-token-real', reason: 'Spam' },
        },
      }),
    );

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'banned@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    expect(
      await screen.findByLabelText(i18n!.t('auth.login.appeal_reason_label')),
    ).toBeInTheDocument();
  });

  it('shows ban reason when provided in error response', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: {
        data: {
          message: 'ACCOUNT_BANNED',
          details: {
            appealToken: 'appeal-token-2',
            reason: 'Severe spam violations',
          },
        },
      },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'spammer@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(screen.getByText(/Severe spam violations/)).toBeInTheDocument();
    });
  });

  it('tells a Profile paused because someone else got into it to write to support, as the server really answers, and offers no appeal', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: {
        status: 401,
        data: {
          message: 'ACCOUNT_SUSPENDED',
          // The server gives this refusal the generic code.
          errorCode: 'HTTP_EXCEPTION',
          details: {
            suspendedUntil: '2026-10-20T00:00:00.000Z',
            cause: 'COMPROMISED',
          },
        },
      },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'ana.shop' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    expect(
      await screen.findByText(i18n!.t('auth.login.suspended_compromised')),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(i18n!.t('auth.login.default_error')),
    ).not.toBeInTheDocument();
  });

  it('shows suspension banner with date and reason when suspended', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: {
        data: {
          message: 'ACCOUNT_SUSPENDED',
          details: {
            suspendedUntil: '2026-10-15T00:00:00.000Z',
            reason: 'Temporary safety hold',
          },
        },
      },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'suspended@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(screen.getByText(/Temporary safety hold/)).toBeInTheDocument();
    });
  });

  it('lets a suspended Profile appeal without showing the ban message', async () => {
    vi.mocked(authApi.login).mockRejectedValueOnce({
      response: {
        data: {
          message: 'ACCOUNT_SUSPENDED',
          details: {
            suspendedUntil: '2026-10-15T00:00:00.000Z',
            appealToken: 'appeal-token-3',
          },
        },
      },
    });

    const { i18n } = renderWithProviders(<Login />);

    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.identifier_label')),
      { target: { value: 'suspended@example.com' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('auth.login.password_label')),
      { target: { value: 'password123' } },
    );
    fireEvent.click(screen.getByTestId('login-submit-button'));

    await waitFor(() => {
      expect(
        screen.getByLabelText(i18n!.t('auth.login.appeal_reason_label')),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByText(i18n!.t('auth.login.banned_message')),
    ).not.toBeInTheDocument();
  });

  it('opens the home page even when the profile cannot be loaded', async () => {
    vi.mocked(profileApi.getMyProfile).mockRejectedValue(new Error('down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const { i18n } = renderWithProviders(<Login />);

    fillAndSubmit(i18n!);

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true }),
    );
    expect(logged).toHaveBeenCalledWith(
      'Failed to fetch profile:',
      new Error('down'),
    );
  });

  describe('security check', () => {
    it('does not sign in until the security check is solved, then sends its token', async () => {
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
      const { i18n } = renderWithProviders(<Login />);

      fillAndSubmit(i18n!);

      expect(
        screen.getByText(i18n!.t('auth.captcha_required')),
      ).toBeInTheDocument();
      expect(authApi.login).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole('button', { name: 'solve security check' }),
      );
      fireEvent.click(screen.getByTestId('login-submit-button'));

      await waitFor(() =>
        expect(authApi.login).toHaveBeenCalledWith(
          expect.objectContaining({ captchaToken: 'captcha-token' }),
        ),
      );
      expect(
        screen.queryByText(i18n!.t('auth.captcha_required')),
      ).not.toBeInTheDocument();
    });

    it('asks for the check again after a refused try, whose answer is spent', async () => {
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: { status: 401, data: { errorCode: 'HTTP_EXCEPTION' } },
      });
      const { i18n } = renderWithProviders(<Login />);
      const check = () =>
        screen.getByRole('button', { name: 'solve security check' });
      fireEvent.click(check());
      fillAndSubmit(i18n!);
      await screen.findByText(i18n!.t('auth.login.default_error'));

      fireEvent.click(screen.getByTestId('login-submit-button'));
      expect(
        screen.getByText(i18n!.t('auth.captcha_required')),
      ).toBeInTheDocument();
      expect(authApi.login).toHaveBeenCalledTimes(1);

      expect(check()).toBeEnabled();
      fireEvent.click(check());
      fireEvent.click(screen.getByTestId('login-submit-button'));
      await waitFor(() => expect(authApi.login).toHaveBeenCalledTimes(2));
      expect(authApi.login).toHaveBeenLastCalledWith(
        expect.objectContaining({ captchaToken: 'captcha-token' }),
      );
    });

    it('sends the code of the second step with a check of its own, once both are there', async () => {
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: { data: { message: '2FA_REQUIRED' } },
      });
      const { i18n } = renderWithProviders(<Login />);
      const check = () =>
        screen.getByRole('button', { name: 'solve security check' });
      fireEvent.click(check());
      fillAndSubmit(i18n!);

      fireEvent.change(
        await screen.findByLabelText(i18n!.t('auth.login.2fa_code')),
        { target: { value: '123456' } },
      );
      expect(authApi.login).toHaveBeenCalledTimes(1);
      // The person is told what the code waits for.
      expect(
        screen.getByText(i18n!.t('auth.captcha_required')),
      ).toBeInTheDocument();

      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: {
          status: 400,
          data: { errorCode: 'HTTP_EXCEPTION', message: 'CAPTCHA_FAILED' },
        },
      });
      fireEvent.click(check());
      await waitFor(() => expect(authApi.login).toHaveBeenCalledTimes(2));
      expect(authApi.login).toHaveBeenLastCalledWith(
        expect.objectContaining({
          twoFactorCode: '123456',
          captchaToken: 'captcha-token',
        }),
      );
      // A refused check is not told as a wrong password, and another is drawn.
      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n!.t('errors.codes.CAPTCHA_FAILED'),
      );
      expect(check()).toBeEnabled();
    });

    it('asks for the check again when going back from the code, whose answer is not kept', async () => {
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
      onTestFinished(() => {
        answer.token = 'captcha-token';
      });
      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: { data: { message: '2FA_REQUIRED' } },
      });
      const { i18n } = renderWithProviders(<Login />);
      const check = () =>
        screen.getByRole('button', { name: 'solve security check' });
      fireEvent.click(check());
      fillAndSubmit(i18n!);
      await screen.findByLabelText(i18n!.t('auth.login.2fa_code'));

      answer.token = 'answer-of-the-code-step';
      fireEvent.click(check());
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('auth.login.back_to_login'),
        }),
      );
      fireEvent.click(await screen.findByTestId('login-submit-button'));
      expect(
        screen.getByText(i18n!.t('auth.captcha_required')),
      ).toBeInTheDocument();
      expect(authApi.login).toHaveBeenCalledTimes(1);

      answer.token = 'answer-of-the-form';
      fireEvent.click(check());
      fireEvent.click(screen.getByTestId('login-submit-button'));
      await waitFor(() => expect(authApi.login).toHaveBeenCalledTimes(2));
      expect(authApi.login).toHaveBeenLastCalledWith(
        expect.objectContaining({ captchaToken: 'answer-of-the-form' }),
      );
    });

    it('refuses to sign in on a production build that has no security check', () => {
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '');
      vi.stubEnv('PROD', true);
      const { i18n } = renderWithProviders(<Login />);

      fillAndSubmit(i18n!);

      expect(
        screen.getByText(i18n!.t('auth.captcha_unavailable')),
      ).toBeInTheDocument();
      expect(authApi.login).not.toHaveBeenCalled();
    });
  });

  describe('two-step verification', () => {
    async function reachCodeStep(i18n: I18nInstance) {
      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: { data: { message: '2FA_REQUIRED' } },
      });
      fillAndSubmit(i18n);
      return screen.findByLabelText(i18n.t('auth.login.2fa_code'));
    }

    it('signs in with the code once all six digits are typed', async () => {
      const { i18n } = renderWithProviders(<Login />);
      const codeInput = await reachCodeStep(i18n!);

      fireEvent.change(codeInput, { target: { value: '12345' } });
      expect(authApi.login).toHaveBeenCalledTimes(1);

      fireEvent.change(codeInput, { target: { value: '123 456' } });

      await waitFor(() =>
        expect(authApi.login).toHaveBeenLastCalledWith(
          expect.objectContaining({
            identifier: 'user@example.com',
            password: 'password123',
            twoFactorCode: '123456',
          }),
        ),
      );
      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true }),
      );
    });

    it('stays in the step after a wrong code, says so and takes another', async () => {
      const { i18n } = renderWithProviders(<Login />);
      const codeInput = await reachCodeStep(i18n!);
      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: {
          status: 401,
          data: { errorCode: 'TWO_FACTOR_CODE_INVALID' },
        },
      });

      fireEvent.change(codeInput, { target: { value: '111111' } });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n!.t('errors.codes.TWO_FACTOR_CODE_INVALID'),
      );
      expect(codeInput).toBeInTheDocument();
      expect(codeInput).toHaveValue('');
      expect(authApi.login).toHaveBeenCalledTimes(2);

      // Enter in the box sends nothing more.
      fireEvent.submit(codeInput.closest('form') as HTMLFormElement);
      expect(authApi.login).toHaveBeenCalledTimes(2);

      fireEvent.change(codeInput, { target: { value: '222222' } });
      await waitFor(() =>
        expect(authApi.login).toHaveBeenLastCalledWith(
          expect.objectContaining({ twoFactorCode: '222222' }),
        ),
      );
    });

    it('goes back to the form when the account turns out to be suspended', async () => {
      const { i18n } = renderWithProviders(<Login />);
      const codeInput = await reachCodeStep(i18n!);
      vi.mocked(authApi.login).mockRejectedValueOnce({
        response: { status: 401, data: { errorCode: 'ACCOUNT_SUSPENDED' } },
      });

      fireEvent.change(codeInput, { target: { value: '123456' } });

      await waitFor(() =>
        expect(
          screen.queryByLabelText(i18n!.t('auth.login.2fa_code')),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getByText(/temporarily suspended/)).toBeInTheDocument();
    });

    it('cannot be left while a code is being checked', async () => {
      const { i18n } = renderWithProviders(<Login />);
      const codeInput = await reachCodeStep(i18n!);
      let refuse: (reason: unknown) => void = () => {};
      vi.mocked(authApi.login).mockReturnValueOnce(
        new Promise<never>((_, reject) => {
          refuse = reject;
        }),
      );
      const back = () =>
        screen.getByRole('button', {
          name: i18n!.t('auth.login.back_to_login'),
        });

      fireEvent.change(codeInput, { target: { value: '123456' } });
      await waitFor(() => expect(back()).toBeDisabled());

      refuse({
        response: {
          status: 401,
          data: { errorCode: 'TWO_FACTOR_CODE_INVALID' },
        },
      });
      await waitFor(() => expect(back()).toBeEnabled());
    });

    describe('with a recovery code', () => {
      const wrong = {
        response: {
          status: 401,
          data: { errorCode: 'TWO_FACTOR_CODE_INVALID' },
        },
      };
      const press = (i18n: I18nInstance, key: string) =>
        fireEvent.click(screen.getByRole('button', { name: i18n.t(key) }));
      async function reachRecovery(i18n: I18nInstance) {
        await reachCodeStep(i18n);
        press(i18n, 'settings.security.2fa.recovery.use');
        return screen.getByLabelText(
          i18n.t('settings.security.2fa.recovery.code_label'),
        );
      }

      it('signs in with it in the place of the code of the app, as it is written', async () => {
        const { i18n } = renderWithProviders(<Login />);
        const box = await reachRecovery(i18n!);
        // Whoever has no codes either is sent to support.
        expect(
          screen.getByText(i18n!.t('auth.login.recovery_none')),
        ).toHaveTextContent(i18n!.t('auth.login.contact_support'));

        fireEvent.change(box, { target: { value: 'ABCDE 23456' } });
        // It waits for the button: only the code of the app goes by itself.
        expect(authApi.login).toHaveBeenCalledTimes(1);
        press(i18n!, 'auth.login.sign_in');

        await waitFor(() =>
          expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true }),
        );
        const sent = vi.mocked(authApi.login).mock.lastCall?.[0];
        expect(sent).toMatchObject({
          identifier: 'user@example.com',
          password: 'password123',
          recoveryCode: 'ABCDE 23456',
        });
        expect(sent).not.toHaveProperty('twoFactorCode');
      });

      it('says a wrong one is not right in its own words, and keeps it to put right', async () => {
        const { i18n } = renderWithProviders(<Login />);
        const box = await reachRecovery(i18n!);
        vi.mocked(authApi.login).mockRejectedValueOnce(wrong);

        fireEvent.change(box, { target: { value: 'abcde-23456' } });
        press(i18n!, 'auth.login.sign_in');

        expect(await screen.findByRole('alert')).toHaveTextContent(
          i18n!.t('settings.security.2fa.recovery.invalid'),
        );
        expect(box).toHaveValue('abcde-23456');
        expect(box).toBeInvalid();
        expect(box).toHaveAccessibleDescription(
          `${i18n!.t('settings.security.2fa.recovery.invalid')} ${i18n!.t('auth.login.recovery_hint')}`,
        );

        fireEvent.change(box, { target: { value: 'abcde-23457' } });

        expect(box).toHaveValue('abcde-23457');
        expect(box).toBeValid();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });

      it('goes on saying there were too many while another is written', async () => {
        const { i18n } = renderWithProviders(<Login />);
        const box = await reachRecovery(i18n!);
        vi.mocked(authApi.login).mockRejectedValueOnce({
          response: {
            status: 429,
            data: { errorCode: 'TWO_FACTOR_TRIES_SPENT' },
          },
        });
        fireEvent.change(box, { target: { value: 'abcde-23456' } });
        press(i18n!, 'auth.login.sign_in');
        const text = i18n!.t('errors.codes.TWO_FACTOR_TRIES_SPENT');
        expect(await screen.findByRole('alert')).toHaveTextContent(text);

        fireEvent.change(box, { target: { value: 'abcde-23457' } });

        expect(screen.getByRole('alert')).toHaveTextContent(text);
      });

      it('goes back to the code of the app, with nothing left of the other', async () => {
        const { i18n } = renderWithProviders(<Login />);
        const box = await reachRecovery(i18n!);
        vi.mocked(authApi.login).mockRejectedValueOnce(wrong);
        fireEvent.change(box, { target: { value: 'abcde-23456' } });
        press(i18n!, 'auth.login.sign_in');
        await screen.findByRole('alert');

        press(i18n!, 'settings.security.2fa.recovery.use_app');

        expect(
          screen.getByLabelText(i18n!.t('auth.login.2fa_code')),
        ).toHaveValue('');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        press(i18n!, 'settings.security.2fa.recovery.use');
        expect(
          screen.getByLabelText(
            i18n!.t('settings.security.2fa.recovery.code_label'),
          ),
        ).toHaveValue('');
      });
    });

    it('returns to the sign-in form from the code step', async () => {
      const { i18n } = renderWithProviders(<Login />);
      await reachCodeStep(i18n!);

      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('auth.login.back_to_login'),
        }),
      );

      expect(
        await screen.findByTestId('login-submit-button'),
      ).toBeInTheDocument();
      expect(
        screen.queryByLabelText(i18n!.t('auth.login.2fa_code')),
      ).not.toBeInTheDocument();
    });
  });

  describe('passkey sign-in', () => {
    function clickPasskey(i18n: I18nInstance) {
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('auth.login.passkey_btn') }),
      );
    }

    it('signs in with the passkey the browser returns, with nothing typed', async () => {
      vi.mocked(passkeyApi.getLoginOptions).mockResolvedValue({
        data: { challenge: 'c' },
      } as never);
      vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred' } as never);
      vi.mocked(passkeyApi.verifyLogin).mockResolvedValue({} as never);
      vi.mocked(getVisitorId).mockResolvedValueOnce('v-1');
      const { i18n } = renderWithProviders(<Login />);

      clickPasskey(i18n!);

      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true }),
      );
      expect(passkeyApi.getLoginOptions).toHaveBeenCalledWith();
      expect(startAuthentication).toHaveBeenCalledWith({
        optionsJSON: { challenge: 'c' },
      });
      expect(passkeyApi.verifyLogin).toHaveBeenCalledWith(
        { id: 'cred' },
        'v-1',
      );
      expect(authApi.login).not.toHaveBeenCalled();
    });

    it('says that none was used when the person closes the prompt', async () => {
      vi.mocked(passkeyApi.getLoginOptions).mockResolvedValue({
        data: { challenge: 'c' },
      } as never);
      vi.mocked(startAuthentication).mockRejectedValue(
        Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }),
      );
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => logged.mockRestore());
      const { i18n } = renderWithProviders(<Login />);

      clickPasskey(i18n!);

      expect(
        await screen.findByText(i18n!.t('auth.login.passkey_none_used')),
      ).toBeInTheDocument();
      expect(passkeyApi.verifyLogin).not.toHaveBeenCalled();
    });

    it('says what to do when the server does not accept the passkey', async () => {
      vi.mocked(passkeyApi.getLoginOptions).mockResolvedValue({
        data: { challenge: 'c' },
      } as never);
      vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred' } as never);
      vi.mocked(passkeyApi.verifyLogin).mockRejectedValue(
        Object.assign(new Error('refused'), {
          status: 400,
          data: { errorCode: 'PASSKEY_REFUSED' },
        }),
      );
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => logged.mockRestore());
      const { i18n } = renderWithProviders(<Login />);

      clickPasskey(i18n!);

      expect(
        await screen.findByText(i18n!.t('errors.codes.PASSKEY_REFUSED')),
      ).toBeInTheDocument();
    });

    it('explains a failed passkey in the app language, not the browser text', async () => {
      vi.mocked(passkeyApi.getLoginOptions).mockResolvedValue({
        data: { challenge: 'c' },
      } as never);
      vi.mocked(startAuthentication).mockRejectedValue(
        new Error('The operation either timed out or was not allowed.'),
      );
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      onTestFinished(() => logged.mockRestore());
      const { i18n } = renderWithProviders(<Login />);

      clickPasskey(i18n!);

      expect(
        await screen.findByText(i18n!.t('auth.login.passkey_error')),
      ).toBeInTheDocument();
      expect(screen.queryByText(/timed out/)).not.toBeInTheDocument();
      expect(passkeyApi.verifyLogin).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith(
        'Passkey authentication error:',
        new Error('The operation either timed out or was not allowed.'),
      );
    });
  });

  describe('appeal from the sign-in page', () => {
    async function reachAppealForm(i18n: I18nInstance) {
      vi.mocked(authApi.login).mockRejectedValueOnce(BANNED_WITH_TOKEN);
      fillAndSubmit(i18n, 'banned@example.com');
      return screen.findByLabelText(i18n.t('auth.login.appeal_reason_label'));
    }

    it('says why the appeal cannot be sent yet once a reason too short is written, spaces not counted', async () => {
      const { i18n } = renderWithProviders(<Login />);
      const reason = await reachAppealForm(i18n!);
      const why = i18n!.t('settings.appeals.reason_short', { min: 10 });
      const submit = screen.getByRole('button', {
        name: i18n!.t('auth.login.submit_appeal'),
      });
      expect(screen.queryByText(why)).not.toBeInTheDocument();
      expect(reason).not.toHaveAttribute('aria-describedby');

      for (const value of ['a mistake', `  a mistake${' '.repeat(10)}`]) {
        fireEvent.change(reason, { target: { value } });
        expect(reason).toHaveAccessibleDescription(why);
        expect(reason).toBeInvalid();
        expect(submit).toBeDisabled();
      }

      fireEvent.change(reason, { target: { value: 'a mistake!' } });
      expect(screen.queryByText(why)).not.toBeInTheDocument();
      expect(submit).toBeEnabled();
    });

    it('sends the appeal with the token of the refused sign-in and returns to the form', async () => {
      vi.mocked(apiClient.post).mockResolvedValue({ data: {} } as never);
      const { i18n } = renderWithProviders(<Login />);
      const reason = await reachAppealForm(i18n!);
      const submit = screen.getByRole('button', {
        name: i18n!.t('auth.login.submit_appeal'),
      });

      fireEvent.change(reason, { target: { value: 'too short' } });
      expect(submit).toBeDisabled();

      fireEvent.change(reason, {
        target: { value: ' This was a mistake, please review. ' },
      });
      fireEvent.click(submit);

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          i18n!.t('auth.login.appeal_success'),
        ),
      );
      expect(apiClient.post).toHaveBeenCalledWith(
        '/appeals',
        {
          targetType: 'ACCOUNT_BAN',
          reason: 'This was a mistake, please review.',
        },
        { headers: { 'x-appeal-token': 'appeal-token-1' } },
      );
      expect(
        await screen.findByTestId('login-submit-button'),
      ).toBeInTheDocument();
      expect(
        screen.queryByLabelText(i18n!.t('auth.login.appeal_reason_label')),
      ).not.toBeInTheDocument();
    });

    it.each([
      ['with no reason given', 400, undefined, 'auth.login.appeal_error'],
      [
        'because its time passed',
        401,
        { errorCode: 'APPEAL_FORM_EXPIRED' },
        'errors.codes.APPEAL_FORM_EXPIRED',
      ],
    ])(
      'keeps the appeal on screen and says so when it is refused %s',
      async (_, status, data, text) => {
        vi.mocked(apiClient.post).mockRejectedValue(
          Object.assign(new Error('Internal server error'), { status, data }),
        );
        const { i18n } = renderWithProviders(<Login />);
        const reason = await reachAppealForm(i18n!);

        fireEvent.change(reason, {
          target: { value: 'This was a mistake, please review.' },
        });
        fireEvent.click(
          screen.getByRole('button', {
            name: i18n!.t('auth.login.submit_appeal'),
          }),
        );

        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(i18n!.t(text)),
        );
        expect(reason).toHaveValue('This was a mistake, please review.');
      },
    );

    it('returns to the sign-in form without appealing', async () => {
      const { i18n } = renderWithProviders(<Login />);
      await reachAppealForm(i18n!);

      fireEvent.click(
        screen.getByRole('button', {
          name: i18n!.t('auth.login.back_to_login'),
        }),
      );

      expect(
        await screen.findByTestId('login-submit-button'),
      ).toBeInTheDocument();
      expect(apiClient.post).not.toHaveBeenCalled();
    });
  });

  // Signing out loads the app again, so what it had to say is shown here.
  describe('a notice left by signing out', () => {
    function WhereNow() {
      return <output data-testid="search">{useLocation().search}</output>;
    }

    it('says the deletion is scheduled, once, and takes it off the address', async () => {
      renderWithProviders(
        <>
          <Login />
          <WhereNow />
        </>,
        {
          routerProps: {
            initialEntries: ['/accounts/login?notice=deletion_scheduled'],
          },
        },
      );

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          'Account scheduled for deletion. Log in within 30 days to restore it.',
          { id: 'sign-out-notice' },
        ),
      );
      expect(toast.success).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(screen.getByTestId('search')).toHaveTextContent(''),
      );
    });

    it('says nothing for a notice it does not know', async () => {
      renderWithProviders(
        <>
          <Login />
          <WhereNow />
        </>,
        {
          routerProps: {
            initialEntries: ['/accounts/login?notice=<b>hello</b>'],
          },
        },
      );

      await waitFor(() =>
        expect(screen.getByTestId('search')).toHaveTextContent(''),
      );
      expect(toast.success).not.toHaveBeenCalled();
    });
  });
});
