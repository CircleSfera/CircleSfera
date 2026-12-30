import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { authApi, profileApi } from '../services';
import { waitlistApi } from '../services/waitlist.service';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import Register from './Register';

vi.mock('../services', () => ({
  authApi: { register: vi.fn() },
  profileApi: { getMyProfile: vi.fn() },
}));
vi.mock('../services/waitlist.service', () => ({
  waitlistApi: { invitation: vi.fn() },
}));
const registration = vi.hoisted(() => ({ open: true as boolean | undefined }));
vi.mock('../hooks/useRegistrationOpen', () => ({
  useRegistrationOpen: () => registration.open,
}));
vi.mock('../utils/visitorId', () => ({
  getVisitorId: vi.fn().mockResolvedValue('visitor-1'),
}));
// The bot check, passed with a button.
// Solved once, it stays so until the form draws another.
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
            onToken('token-1');
          }}
        >
          pass the check
        </button>
      );
    },
  };
});
vi.mock('react-hot-toast', () => {
  const t = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: t, toast: t };
});

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

const yearsAgo = (years: number) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  return d.toISOString().slice(0, 10);
};

function fillForm(i18n: { t: (k: string) => string }, dob: string) {
  const field = (key: string, value: string) =>
    fireEvent.change(screen.getByLabelText(i18n.t(key), { exact: false }), {
      target: { value },
    });
  field('auth.register.email_label', 'ana@example.com');
  field('auth.register.username_label', 'ana');
  field('auth.register.fullname_label', 'Ana');
  field('auth.register.password_label', 'secret123');
  if (dob) field('auth.register.dob_label', dob);
  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('auth.register.sign_up') }),
  );
}

function Address() {
  const { pathname, search } = useLocation();
  return <p>{pathname + search}</p>;
}

describe('Register', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registration.open = true;
    useAuthStore.setState({ isAuthenticated: false, profile: null });
  });

  it('goes to the front page, with what was opened, while no account can be created', () => {
    registration.open = false;
    renderWithProviders(
      <Routes>
        <Route path="/accounts/signup" element={<Register />} />
        <Route path="/" element={<Address />} />
      </Routes>,
      {
        routerProps: {
          initialEntries: ['/accounts/signup?next=%2Fp%2Fpost-1'],
        },
      },
    );

    expect(screen.getByText('/?next=%2Fp%2Fpost-1')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Password/)).not.toBeInTheDocument();
  });

  describe('with the personal link of the Waitlist', () => {
    const openLink = () =>
      renderWithProviders(
        <Routes>
          <Route path="/accounts/signup" element={<Register />} />
          <Route path="/" element={<Address />} />
        </Routes>,
        {
          routerProps: {
            initialEntries: ['/accounts/signup?token=tok.sig'],
          },
        },
      );
    const invited = (email: string) =>
      vi
        .mocked(waitlistApi.invitation)
        .mockResolvedValue({ data: { email } } as never);

    it('creates the account before sign-ups open, with the invited address and no other', async () => {
      registration.open = false;
      invited('eva@example.com');
      vi.mocked(authApi.register).mockResolvedValue({} as never);
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        data: { id: 'p1', username: 'ana' },
      } as never);
      const { i18n } = openLink();

      const email = await screen.findByLabelText(/Email/);
      expect(email).toHaveValue('eva@example.com');
      expect(email).toHaveAttribute('readonly');
      expect(email).toHaveAccessibleDescription(/left on the Waitlist/);
      expect(waitlistApi.invitation).toHaveBeenCalledWith('tok.sig');

      const field = (key: string, value: string) =>
        fireEvent.change(
          screen.getByLabelText(i18n!.t(key), { exact: false }),
          { target: { value } },
        );
      field('auth.register.username_label', 'eva');
      field('auth.register.password_label', 'secret123');
      field('auth.register.dob_label', yearsAgo(20));
      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('auth.register.sign_up') }),
      );
      await waitFor(() =>
        expect(authApi.register).toHaveBeenCalledWith(
          expect.objectContaining({
            email: 'eva@example.com',
            invitationToken: 'tok.sig',
          }),
        ),
      );
    });

    it('lets another address be written once sign-ups are open', async () => {
      invited('eva@example.com');
      openLink();
      const email = await screen.findByLabelText(/Email/);
      expect(email).toHaveValue('eva@example.com');
      expect(email).not.toHaveAttribute('readonly');
    });

    it('says that a link is over, with the way to sign in', async () => {
      registration.open = false;
      vi.mocked(waitlistApi.invitation).mockRejectedValue({
        response: { status: 400 },
      });
      openLink();
      expect(
        await screen.findByRole('heading', { name: /no longer works/ }),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText(/Password/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button'));
      expect(navigate).toHaveBeenCalledWith('/accounts/login');
    });

    it('signs up as anyone with a link that is over once sign-ups are open', async () => {
      vi.mocked(waitlistApi.invitation).mockRejectedValue({
        response: { status: 400 },
      });
      openLink();
      expect(await screen.findByLabelText(/Email/)).toHaveValue('');
    });

    it('sends a link that could not be looked at, and not one that is over', async () => {
      vi.mocked(authApi.register).mockRejectedValue(new Error('500'));
      const sent = async (failure: unknown) => {
        vi.mocked(waitlistApi.invitation).mockRejectedValue(failure);
        const { i18n, unmount } = openLink();
        await screen.findByLabelText(/Email/);
        fillForm(i18n!, yearsAgo(20));
        await waitFor(() => expect(authApi.register).toHaveBeenCalled());
        const [data] = vi.mocked(authApi.register).mock.lastCall!;
        vi.mocked(authApi.register).mockClear();
        unmount();
        return data.invitationToken;
      };
      expect(await sent(new Error('offline'))).toBe('tok.sig');
      expect(await sent({ response: { status: 400 } })).toBe(undefined);
    });

    it('shows the address of another link opened after the first', async () => {
      registration.open = false;
      vi.mocked(waitlistApi.invitation).mockImplementation(
        async (token) => ({ data: { email: `${token}@example.com` } }) as never,
      );
      renderWithProviders(
        <>
          <Link to="/accounts/signup?token=eva">eva</Link>
          <Link to="/accounts/signup?token=ana">ana</Link>
          <Routes>
            <Route path="/accounts/signup" element={<Register />} />
          </Routes>
        </>,
        {
          routerProps: { initialEntries: ['/accounts/signup?token=eva'] },
        },
      );
      const shows = (email: string) =>
        waitFor(() =>
          expect(screen.getByLabelText(/Email/)).toHaveValue(email),
        );
      await shows('eva@example.com');
      fireEvent.click(screen.getByRole('link', { name: 'ana' }));
      await shows('ana@example.com');
      // Both are known by now: nothing is asked in between.
      fireEvent.click(screen.getByRole('link', { name: 'eva' }));
      await shows('eva@example.com');
    });

    it('keeps what is written when the connection comes back', async () => {
      vi.mocked(waitlistApi.invitation).mockRejectedValue(new Error('offline'));
      openLink();
      const email = await screen.findByLabelText(/Email/);
      fireEvent.change(email, { target: { value: 'ana@example.com' } });
      const asked = vi.mocked(waitlistApi.invitation).mock.calls.length;

      // What asks again on its own does it a moment later.
      await act(async () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(waitlistApi.invitation).toHaveBeenCalledTimes(asked);
      expect(screen.getByLabelText(/Email/)).toHaveValue('ana@example.com');
    });

    it('asks again when the link could not be looked at, and never says it is over', async () => {
      registration.open = false;
      vi.mocked(waitlistApi.invitation).mockRejectedValue(new Error('offline'));
      openLink();
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(screen.queryByText(/no longer works/)).not.toBeInTheDocument();

      let answer = (_: unknown) => {};
      vi.mocked(waitlistApi.invitation).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }) as never,
      );
      fireEvent.click(retry);
      // Still there while it is asked again.
      await waitFor(() => expect(retry).toBeDisabled());
      expect(retry).toBeInTheDocument();
      answer({ data: { email: 'eva@example.com' } });
      expect(await screen.findByLabelText(/Email/)).toHaveValue(
        'eva@example.com',
      );
    });
  });

  it('shows neither until it is known which', () => {
    registration.open = undefined;
    const { container } = renderWithProviders(<Register />);
    expect(container).toBeEmptyDOMElement();
  });

  it('creates the account with the app language and goes to onboarding', async () => {
    vi.mocked(authApi.register).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1', username: 'ana' },
    } as never);
    const { i18n } = renderWithProviders(<Register />, {
      routerProps: {
        initialEntries: ['/accounts/emailsignup'],
      },
    });

    fillForm(i18n!, yearsAgo(20));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/onboarding'));
    expect(authApi.register).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'ana@example.com',
        username: 'ana',
        visitorId: 'visitor-1',
        locale: 'en',
        // Told about the newsletter and did not say no.
        newsletter: true,
      }),
    );
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      profile: { id: 'p1' },
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it('goes home instead of onboarding while the email is not verified', async () => {
    vi.mocked(authApi.register).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1', username: 'ana', emailConfirmed: false },
    } as never);
    const { i18n } = renderWithProviders(<Register />);

    fillForm(i18n!, yearsAgo(20));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    expect(navigate).not.toHaveBeenCalledWith('/onboarding');
  });

  // A visitor asked for an account by a link goes back to it.
  it('goes back to what the visitor opened while the email is not verified', async () => {
    vi.mocked(authApi.register).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1', username: 'ana', emailConfirmed: false },
    } as never);
    const { i18n } = renderWithProviders(<Register />, {
      routerProps: { initialEntries: ['/accounts/signup?next=%2Fp%2Fpost-1'] },
    });

    expect(
      screen.getByRole('link', { name: i18n!.t('auth.register.sign_in_link') }),
    ).toHaveAttribute('href', '/accounts/login?next=%2Fp%2Fpost-1');

    fillForm(i18n!, yearsAgo(20));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/p/post-1'));
  });

  it('tells the person about the newsletter and sends their no', async () => {
    vi.mocked(authApi.register).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p1', username: 'ana' },
    } as never);
    const { i18n } = renderWithProviders(<Register />);

    expect(
      screen.getByText(i18n!.t('auth.register.newsletter_notice')),
    ).toBeInTheDocument();
    const no = screen.getByRole('checkbox', {
      name: i18n!.t('auth.register.newsletter_no'),
    });
    expect(no).not.toBeChecked();
    fireEvent.click(no);
    fillForm(i18n!, yearsAgo(20));

    await waitFor(() =>
      expect(authApi.register).toHaveBeenCalledWith(
        expect.objectContaining({ newsletter: false }),
      ),
    );
  });

  it('still goes to onboarding when the profile cannot be loaded yet', async () => {
    vi.mocked(authApi.register).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockRejectedValue(new Error('later'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const { i18n } = renderWithProviders(<Register />);

    fillForm(i18n!, yearsAgo(30));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/onboarding'));
    expect(logged).toHaveBeenCalledWith(
      'Failed to fetch profile:',
      new Error('later'),
    );
  });

  // The server's rule (circlesfera-shared, usernames.ts), as Instagram: no
  // dot at the start or the end, no two dots in a row.
  it('takes a username only in the shape the server takes', () => {
    const { i18n } = renderWithProviders(<Register />);
    const input = screen.getByLabelText(
      i18n!.t('auth.register.username_label'),
      { exact: false },
    ) as HTMLInputElement;
    const valid = (value: string) => {
      fireEvent.change(input, { target: { value } });
      return input.checkValidity();
    };

    expect(valid('.ana')).toBe(false);
    expect(valid('ana.')).toBe(false);
    expect(valid('an..a')).toBe(false);
    expect(valid('ana!')).toBe(false);
    expect(valid('an.a')).toBe(true);
    expect(valid('ana_ruiz.21')).toBe(true);
  });

  it('requires a date of birth and refuses anyone under 16', async () => {
    const { i18n } = renderWithProviders(<Register />);

    // The date field is required, so the browser blocks an empty submit;
    // the form still checks it in case the browser lets it through.
    fillForm(i18n!, '');
    const form = screen
      .getByLabelText(i18n!.t('auth.register.email_label'), {
        exact: false,
      })
      .closest('form');
    fireEvent.submit(form!);
    expect(toast.error).toHaveBeenCalledWith(
      i18n!.t('auth.register.dob_required'),
    );

    fillForm(i18n!, yearsAgo(15));
    expect(toast.error).toHaveBeenCalledWith(
      i18n!.t('auth.register.age_error'),
    );
    expect(authApi.register).not.toHaveBeenCalled();
  });

  it('says the password is a leaked one when that is why it was refused', async () => {
    vi.mocked(authApi.register).mockRejectedValue(
      Object.assign(new Error('leaked'), {
        status: 400,
        data: { errorCode: 'PASSWORD_LEAKED' },
      }),
    );
    const { i18n } = renderWithProviders(<Register />);

    fillForm(i18n!, yearsAgo(25));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('errors.codes.PASSWORD_LEAKED'),
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['EMAIL_ALREADY_REGISTERED', 409, undefined, /already has an account/],
    ['USERNAME_TAKEN', 409, undefined, /username is already taken/],
    ['USERNAME_RESERVED', 400, undefined, /username is not available/],
    ['SIGN_UP_UNDER_AGE', 400, { minAge: 16 }, /from age 16/],
  ])(
    'says why the sign-up was refused: %s',
    async (errorCode, status, details, text) => {
      vi.mocked(authApi.register).mockRejectedValue(
        Object.assign(new Error('server text, never shown'), {
          status,
          data: { errorCode, details },
        }),
      );
      const { i18n } = renderWithProviders(<Register />);

      fillForm(i18n!, yearsAgo(25));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(text)),
      );
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it('says so when the sign-up is refused instead of staying silent', async () => {
    vi.mocked(authApi.register).mockRejectedValue(
      Object.assign(new Error('Email already registered'), { status: 409 }),
    );
    const { i18n } = renderWithProviders(<Register />);

    fillForm(i18n!, yearsAgo(25));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('auth.register.default_error'),
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it('has no invite code: no field, and a code in an old link is not sent', async () => {
    vi.mocked(authApi.register).mockResolvedValue({} as never);
    vi.mocked(profileApi.getMyProfile).mockResolvedValue({
      data: { id: 'p-1' },
    } as never);
    const { i18n } = renderWithProviders(<Register />, {
      routerProps: {
        initialEntries: ['/accounts/signup?inviteCode=FROM-LINK'],
        useTransitions: false,
      },
    });

    expect(screen.queryByLabelText(/invit/i)).not.toBeInTheDocument();
    expect(screen.getByText('Your world, connected.')).toBeInTheDocument();
    fillForm(i18n!, yearsAgo(25));

    await waitFor(() => expect(authApi.register).toHaveBeenCalled());
    expect(vi.mocked(authApi.register).mock.calls[0][0]).not.toHaveProperty(
      'inviteCode',
    );
  });

  describe('the age, counted to the day', () => {
    const born = (years: number, days: number) => {
      const d = new Date();
      d.setFullYear(d.getFullYear() - years);
      d.setDate(d.getDate() + days);
      // The local day, as the date field gives it.
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    it('refuses someone who turns 16 tomorrow', () => {
      const { i18n } = renderWithProviders(<Register />);

      fillForm(i18n!, born(16, 1));

      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('auth.register.age_error'),
      );
      expect(authApi.register).not.toHaveBeenCalled();
    });

    it('takes someone who turns 16 today', async () => {
      vi.mocked(authApi.register).mockResolvedValue({} as never);
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        data: { id: 'p-1' },
      } as never);
      const { i18n } = renderWithProviders(<Register />);

      fillForm(i18n!, born(16, 0));

      await waitFor(() => expect(authApi.register).toHaveBeenCalled());
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('with the bot check on', () => {
    beforeEach(() => {
      vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('asks for the check again after a refused sign-up, whose answer is spent', async () => {
      vi.mocked(authApi.register).mockRejectedValueOnce({
        response: { status: 409 },
      });
      const { i18n } = renderWithProviders(<Register />);
      const check = () =>
        screen.getByRole('button', { name: 'pass the check' });
      fireEvent.click(check());
      fillForm(i18n!, yearsAgo(25));

      await waitFor(() => expect(check()).toBeEnabled());
      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('auth.register.sign_up') }),
      );
      expect(toast.error).toHaveBeenLastCalledWith(
        i18n!.t('auth.captcha_required'),
      );
      expect(authApi.register).toHaveBeenCalledTimes(1);
    });

    it('does not send the form until the check is passed, and sends its token after', async () => {
      vi.mocked(authApi.register).mockResolvedValue({} as never);
      vi.mocked(profileApi.getMyProfile).mockResolvedValue({
        data: { id: 'p-1' },
      } as never);
      const { i18n } = renderWithProviders(<Register />);

      fillForm(i18n!, yearsAgo(25));
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('auth.captcha_required'),
      );
      expect(authApi.register).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'pass the check' }));
      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('auth.register.sign_up') }),
      );

      await waitFor(() =>
        expect(authApi.register).toHaveBeenCalledWith(
          expect.objectContaining({ captchaToken: 'token-1' }),
        ),
      );
    });
  });
});
