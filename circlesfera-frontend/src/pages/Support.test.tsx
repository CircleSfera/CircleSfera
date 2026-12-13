import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import { Support } from './Support';

vi.mock('../services/api', () => ({
  apiClient: {
    post: vi.fn(),
    get: vi.fn().mockResolvedValue({ data: { data: [], meta: {} } }),
  },
}));
vi.mock('../components/common/SEO', () => ({ default: () => null }));
// The bot check, passed with a button.
vi.mock('../components/auth/TurnstileWidget', () => ({
  default: ({ onToken }: { onToken: (token: string | null) => void }) => (
    <button type="button" onClick={() => onToken('token-1')}>
      pass the check
    </button>
  ),
}));

const clientError = (status: number | undefined, extra: object = {}) =>
  Object.assign(new Error('server text, never shown'), {
    status,
    data: {},
    ...extra,
  });

describe('Support', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      isAuthenticated: true,
      profile: {
        id: 'p1',
        userId: 'u1',
        user: { email: 'ana@example.com' },
      } as never,
    });
  });

  const submit = (t: (k: string) => string) => {
    fireEvent.change(
      screen.getByPlaceholderText(t('supportPage.subject_placeholder')),
      {
        target: { value: 'Payment' },
      },
    );
    fireEvent.change(
      screen.getByPlaceholderText(t('supportPage.message_placeholder')),
      {
        target: { value: 'My plan did not renew' },
      },
    );
    fireEvent.submit(
      screen
        .getByPlaceholderText(t('supportPage.subject_placeholder'))
        .closest('form')!,
    );
  };

  it('says why a ticket could not be sent instead of always the generic text', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(
      clientError(undefined, { isNetworkError: true }),
    );
    const { i18n } = renderWithProviders(<Support />);

    submit(i18n!.t.bind(i18n));

    expect(
      await screen.findByText(i18n!.t('errors.generic.network')),
    ).toBeInTheDocument();
    expect(screen.queryByText(/server text/)).not.toBeInTheDocument();
  });

  it('falls back to its own message for an unexplained failure', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(clientError(400));
    const { i18n } = renderWithProviders(<Support />);

    submit(i18n!.t.bind(i18n));

    expect(
      await screen.findByText(i18n!.t('supportPage.error_generic')),
    ).toBeInTheDocument();
  });

  it('signed in, sends to the requests of the account and asks for no email', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} } as never);
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    expect(
      screen.queryByLabelText(t('supportPage.guest.email_label')),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'pass the check' }),
    ).not.toBeInTheDocument();
    submit(t);

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/support/tickets',
        expect.objectContaining({ email: 'ana@example.com', userId: 'u1' }),
      ),
    );
    expect(apiClient.post).not.toHaveBeenCalledWith(
      '/support/guest-tickets',
      expect.anything(),
    );
  });

  it('sends the topic the participant chose with the ticket', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} } as never);
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    fireEvent.change(screen.getByLabelText(t('supportPage.category_label')), {
      target: { value: 'PAYMENTS' },
    });
    submit(t);

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        '/support/tickets',
        expect.objectContaining({ category: 'PAYMENTS' }),
      ),
    );
  });
});

describe('Support without signing in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ isAuthenticated: false, profile: null });
  });

  const fillGuestForm = (t: (k: string) => string) => {
    fireEvent.change(
      screen.getByLabelText(t('supportPage.guest.email_label')),
      {
        target: { value: 'locked@example.com' },
      },
    );
    fireEvent.change(screen.getByLabelText(t('supportPage.category_label')), {
      target: { value: 'ACCOUNT' },
    });
    fireEvent.change(screen.getByLabelText(t('supportPage.subject_label')), {
      target: { value: 'I cannot get in' },
    });
    fireEvent.change(screen.getByLabelText(t('supportPage.message_label')), {
      target: { value: 'My account is locked since yesterday.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'pass the check' }));
  };

  const send = (t: (k: string) => string) =>
    fireEvent.submit(
      screen
        .getByLabelText(t('supportPage.guest.email_label'))
        .closest('form')!,
    );

  const expectInputsKept = (t: (k: string) => string) => {
    expect(
      screen.getByLabelText(t('supportPage.guest.email_label')),
    ).toHaveValue('locked@example.com');
    expect(screen.getByLabelText(t('supportPage.category_label'))).toHaveValue(
      'ACCOUNT',
    );
    expect(screen.getByLabelText(t('supportPage.subject_label'))).toHaveValue(
      'I cannot get in',
    );
    expect(screen.getByLabelText(t('supportPage.message_label'))).toHaveValue(
      'My account is locked since yesterday.',
    );
  };

  it('shows a form with email, topic, subject, message and the bot check', () => {
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    expect(
      screen.getByLabelText(t('supportPage.guest.email_label')),
    ).toHaveAttribute('type', 'email');
    expect(
      screen.getByLabelText(t('supportPage.category_label')),
    ).toBeEnabled();
    expect(screen.getByLabelText(t('supportPage.subject_label'))).toBeEnabled();
    expect(screen.getByLabelText(t('supportPage.message_label'))).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'pass the check' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: t('supportPage.submit') }),
    ).toBeEnabled();
    // Signing in, for whoever can, comes back here.
    const form = screen
      .getByLabelText(t('supportPage.guest.email_label'))
      .closest('form')!;
    expect(
      within(form).getByRole('link', {
        name: t('supportPage.guest.sign_in_link'),
      }),
    ).toHaveAttribute('href', '/accounts/login?next=%2Fsupport');
    expect(form).toHaveTextContent(t('supportPage.guest.sign_in_hint'));
  });

  it('sends exactly what the guest route takes, in the language of the app', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, reference: 4821 },
    } as never);
    const { i18n } = renderWithProviders(<Support />, { lng: 'es' });
    const t = i18n!.t.bind(i18n);

    fillGuestForm(t);
    send(t);

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith('/support/guest-tickets', {
        email: 'locked@example.com',
        subject: 'I cannot get in',
        message: 'My account is locked since yesterday.',
        category: 'ACCOUNT',
        locale: 'es',
        captchaToken: 'token-1',
      }),
    );
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it('names the reference and the address the answer goes to', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, reference: 4821 },
    } as never);
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    fillGuestForm(t);
    send(t);

    expect(
      await screen.findByText('Request #4821 received'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The answer will arrive by email at locked@example.com.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/mention #4821/)).toBeInTheDocument();
    // It has no account, so it cannot be followed in the app.
    expect(screen.queryByText(/follow it in the app/)).not.toBeInTheDocument();
  });

  it.each([
    ['CAPTCHA_REQUIRED', 'errors.codes.CAPTCHA_REQUIRED'],
    ['CAPTCHA_FAILED', 'errors.codes.CAPTCHA_FAILED'],
  ])(
    'says the bot check was refused (%s) and keeps what was typed',
    async (code, key) => {
      vi.mocked(apiClient.post).mockRejectedValue(
        clientError(400, {
          data: { message: code, errorCode: 'HTTP_EXCEPTION' },
        }),
      );
      const { i18n } = renderWithProviders(<Support />);
      const t = i18n!.t.bind(i18n);

      fillGuestForm(t);
      send(t);

      expect(await screen.findByRole('alert')).toHaveTextContent(t(key));
      expectInputsKept(t);
    },
  );

  it.each([
    // The cap of one address.
    'Too many requests from this address',
    // The form busy for everyone.
    'Too many requests right now: try again later',
  ])(
    'asks to wait and try later on a 429 (%s) and keeps what was typed',
    async (serverText) => {
      vi.mocked(apiClient.post).mockRejectedValue(
        clientError(429, { data: { message: serverText } }),
      );
      const { i18n } = renderWithProviders(<Support />);
      const t = i18n!.t.bind(i18n);

      fillGuestForm(t);
      send(t);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        t('supportPage.guest.error_too_many'),
      );
      expect(screen.queryByText(serverText)).not.toBeInTheDocument();
      expectInputsKept(t);
    },
  );

  it('says the form is unavailable for a moment on a 503 and keeps what was typed', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(
      clientError(503, {
        data: {
          message: 'Requests without an account cannot be taken right now',
        },
      }),
    );
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    fillGuestForm(t);
    send(t);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      t('supportPage.guest.error_unavailable'),
    );
    expect(
      screen.queryByText(/cannot be taken right now/),
    ).not.toBeInTheDocument();
    expectInputsKept(t);
  });

  it('says which fields to check when the server refuses them', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(
      clientError(400, {
        data: { message: ['email must be an email'] },
      }),
    );
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    fillGuestForm(t);
    send(t);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      t('supportPage.guest.error_invalid'),
    );
    expectInputsKept(t);
  });

  it('draws the bot check again after a refusal: an answer is good once', async () => {
    vi.mocked(apiClient.post)
      .mockRejectedValueOnce(
        clientError(400, { data: { message: 'CAPTCHA_FAILED' } }),
      )
      .mockResolvedValueOnce({
        data: { success: true, reference: 7 },
      } as never);
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    fillGuestForm(t);
    send(t);
    await screen.findByRole('alert');
    // Sent again without passing the new check: no spent token goes along.
    send(t);

    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.post).mock.calls[1][1]).toEqual(
      expect.objectContaining({ captchaToken: undefined }),
    );
  });

  it('draws the bot check again after a request is taken: writing again sends no spent token', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, reference: 8 },
    } as never);
    const { i18n } = renderWithProviders(<Support />);
    const t = i18n!.t.bind(i18n);

    fillGuestForm(t);
    send(t);
    fireEvent.click(
      await screen.findByRole('button', {
        name: t('supportPage.guest.write_again'),
      }),
    );
    // A new request, sent without passing the new check.
    fireEvent.change(screen.getByLabelText(t('supportPage.category_label')), {
      target: { value: 'OTHER' },
    });
    fireEvent.change(screen.getByLabelText(t('supportPage.subject_label')), {
      target: { value: 'One more thing' },
    });
    fireEvent.change(screen.getByLabelText(t('supportPage.message_label')), {
      target: { value: 'I forgot to say which phone I use.' },
    });
    send(t);

    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.post).mock.calls[1][1]).toEqual(
      expect.objectContaining({ captchaToken: undefined }),
    );
  });
});
