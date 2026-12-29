import { fireEvent, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { waitlistApi } from '../../services/waitlist.service';
import { renderWithProviders } from '../../test/test-utils';
import { WaitlistForm } from './WaitlistForm';

vi.mock('../../services/waitlist.service', () => ({
  waitlistApi: { join: vi.fn() },
}));
// The bot check, passed with a button.
vi.mock('../auth/TurnstileWidget', () => ({
  default: ({ onToken }: { onToken: (token: string | null) => void }) => (
    <button type="button" onClick={() => onToken('token-1')}>
      pass the check
    </button>
  ),
}));
vi.mock('react-hot-toast', () => {
  const t = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: t, toast: t };
});

const join = vi.mocked(waitlistApi.join);
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), {
    target: { value },
  });

describe('WaitlistForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('leaves the email with the language of the app and says to look at the mailbox', async () => {
    join.mockResolvedValue({} as never);
    renderWithProviders(<WaitlistForm />, { lng: 'es' });

    type('Tu email', ' ana@example.com ');
    fireEvent.click(screen.getByRole('button', { name: 'Recibir invitación' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Mira tu correoSi ana@example.com aún no tiene cuenta, te enviamos un enlace',
    );
    expect(join).toHaveBeenCalledWith({
      email: 'ana@example.com',
      locale: 'es',
      captchaToken: undefined,
    });
  });

  it('says the email that was sent, not one written while it was going', async () => {
    let answer = (_: unknown) => {};
    join.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    renderWithProviders(<WaitlistForm />);
    type('Your email', 'ana@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Get my invitation' }));
    await waitFor(() => expect(join).toHaveBeenCalled());
    type('Your email', 'bea@example.com');
    answer({});

    expect(await screen.findByRole('status')).toHaveTextContent(
      'ana@example.com',
    );
  });

  it('says what the email is for, from what age, and where to read more', () => {
    renderWithProviders(<WaitlistForm />);

    expect(screen.getByText(/You must be 16 or older/)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Privacy Policy' }),
    ).toHaveAttribute('href', '/privacy');
  });

  it('asks for a valid email before anything is sent', () => {
    renderWithProviders(<WaitlistForm />);
    type('Your email', 'ana@example');
    fireEvent.click(screen.getByRole('button', { name: 'Get my invitation' }));
    expect(toast.error).toHaveBeenCalledWith(
      'Enter a valid email, such as ana@example.com.',
    );
    expect(join).not.toHaveBeenCalled();
  });

  it('keeps what was written when it could not be saved', async () => {
    join.mockRejectedValue(new Error('no'));
    renderWithProviders(<WaitlistForm />);

    type('Your email', 'ana@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Get my invitation' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'It could not be saved. Try again.',
      ),
    );
    expect(screen.getByRole('textbox')).toHaveValue('ana@example.com');
  });

  it('loads the bot check only once the person starts to write', () => {
    renderWithProviders(<WaitlistForm />);
    expect(screen.queryByText('pass the check')).not.toBeInTheDocument();
    type('Your email', 'a');
    expect(screen.getByText('pass the check')).toBeInTheDocument();
  });
});

describe('WaitlistForm with the bot check on', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('waits for the check, sends its token, and asks for another after a failure', async () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
    vi.resetModules();
    onTestFinished(() => {
      vi.resetModules();
    });
    const { WaitlistForm: Checked } = await import('./WaitlistForm');
    const { waitlistApi: api } = await import(
      '../../services/waitlist.service'
    );
    vi.mocked(api.join).mockRejectedValueOnce(new Error('no'));
    const { toast: shown } = await import('react-hot-toast');
    renderWithProviders(<Checked />);
    const send = () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Get my invitation' }),
      );

    type('Your email', 'ana@example.com');
    send();
    expect(api.join).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('pass the check'));
    send();
    await waitFor(() =>
      expect(api.join).toHaveBeenCalledWith(
        expect.objectContaining({ captchaToken: 'token-1' }),
      ),
    );
    await waitFor(() => expect(shown.error).toHaveBeenCalledTimes(2));

    // The token is spent: nothing is sent again with it.
    send();
    expect(api.join).toHaveBeenCalledTimes(1);
  });
});
