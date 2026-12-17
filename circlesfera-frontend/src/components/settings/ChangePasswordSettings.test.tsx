import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { i18n as I18nInstance } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '../../services/auth.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import { ChangePasswordSettings } from './ChangePasswordSettings';

vi.mock('../../services/auth.service', () => ({
  authApi: { changePassword: vi.fn() },
}));

const api = vi.mocked(authApi);
const OLD = 'the old password';
const NEW = 'a brand new password';

const k = (key: string) => `settings.security.password.${key}`;

function show(onChanged = vi.fn()) {
  const view = renderWithProviders(
    <ChangePasswordSettings onChanged={onChanged} />,
  );
  const i18n = view.i18n as I18nInstance;
  fireEvent.click(screen.getByRole('button', { name: i18n.t(k('open')) }));
  return { i18n, onChanged };
}

function fill(
  i18n: I18nInstance,
  values: { current?: string; next?: string; repeat?: string },
) {
  const set = (key: string, value?: string) => {
    if (value === undefined) return;
    const field = screen.getByLabelText(i18n.t(k(key)));
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };
  set('current', values.current);
  set('new', values.next);
  set('confirm', values.repeat);
}

const submit = (i18n: I18nInstance) =>
  screen.getByRole('button', { name: i18n.t(k('submit')) });

describe('ChangePasswordSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.changePassword.mockResolvedValue({
      data: { message: 'Password changed' },
    } as never);
  });

  it('opens a form with the current, new and repeated password, named for the password manager', () => {
    const { i18n } = show();

    expect(screen.getByLabelText(i18n.t(k('current')))).toHaveAttribute(
      'autocomplete',
      'current-password',
    );
    expect(screen.getByLabelText(i18n.t(k('new')))).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    expect(screen.getByLabelText(i18n.t(k('confirm')))).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    expect(screen.getByText(i18n.t(k('rule')))).toBeInTheDocument();
    expect(submit(i18n)).toBeDisabled();
  });

  it('takes the current password whole, however long, and limits only the new one', () => {
    const { i18n } = show();

    expect(screen.getByLabelText(i18n.t(k('current')))).not.toHaveAttribute(
      'maxlength',
    );
    expect(screen.getByLabelText(i18n.t(k('new')))).toHaveAttribute(
      'maxlength',
      '128',
    );
    expect(screen.getByLabelText(i18n.t(k('confirm')))).toHaveAttribute(
      'maxlength',
      '128',
    );
  });

  it('shows and hides what was typed in each field', () => {
    const { i18n } = show();
    const current = screen.getByLabelText(i18n.t(k('current')));
    expect(current).toHaveAttribute('type', 'password');

    const [toggle] = screen.getAllByRole('button', { name: i18n.t(k('show')) });
    fireEvent.click(toggle);
    expect(current).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAccessibleName(i18n.t(k('hide')));

    fireEvent.click(toggle);
    expect(current).toHaveAttribute('type', 'password');
  });

  it('keeps the button off and says why while the new password is under 8 characters', () => {
    const { i18n } = show();

    fill(i18n, { current: OLD, next: 'short', repeat: 'short' });

    expect(screen.getByText(i18n.t(k('too_short')))).toBeInTheDocument();
    expect(submit(i18n)).toBeDisabled();
    fireEvent.submit(submit(i18n).closest('form') as HTMLFormElement);
    expect(api.changePassword).not.toHaveBeenCalled();
  });

  it('keeps the button off and says so while the two new passwords differ', () => {
    const { i18n } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: `${NEW}!` });

    expect(screen.getByText(i18n.t(k('mismatch')))).toBeInTheDocument();
    expect(submit(i18n)).toBeDisabled();
  });

  it('keeps the button off without the current password', () => {
    const { i18n } = show();

    fill(i18n, { next: NEW, repeat: NEW });

    expect(submit(i18n)).toBeDisabled();
  });

  it('sends the current and the new password, then says the other sessions were signed out', async () => {
    const { i18n, onChanged } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: NEW });
    expect(submit(i18n)).toBeEnabled();
    fireEvent.click(submit(i18n));

    expect(await screen.findByRole('status')).toHaveTextContent(
      i18n.t(k('success')),
    );
    expect(api.changePassword).toHaveBeenCalledTimes(1);
    expect(api.changePassword).toHaveBeenCalledWith({
      currentPassword: OLD,
      newPassword: NEW,
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
    // The form closes and nothing typed is kept.
    expect(
      screen.queryByLabelText(i18n.t(k('current'))),
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      'a wrong current password, next to that field',
      401,
      { errorCode: 'CURRENT_PASSWORD_INCORRECT' },
      'errors.codes.CURRENT_PASSWORD_INCORRECT',
      'current',
    ],
    [
      'the same password again, next to the new one',
      400,
      { errorCode: 'PASSWORD_UNCHANGED' },
      'errors.codes.PASSWORD_UNCHANGED',
      'new',
    ],
    [
      'a leaked password, next to the new one',
      400,
      { errorCode: 'PASSWORD_LEAKED' },
      'errors.codes.PASSWORD_LEAKED',
      'new',
    ],
    [
      'a password the server finds too short, next to the new one',
      400,
      { errorCode: 'HTTP_EXCEPTION', message: ['newPassword too short'] },
      k('too_short'),
      'new',
    ],
  ])('says why it was refused: %s', async (_name, status, data, key, field) => {
    api.changePassword.mockRejectedValue({ status, data });
    const { i18n, onChanged } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: NEW });
    fireEvent.click(submit(i18n));

    const input = screen.getByLabelText(i18n.t(k(field)));
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveAccessibleDescription(i18n.t(key));
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each([
    ['too many attempts', 429, {}, 'errors.generic.rate_limited'],
    ['a server failure', 500, {}, 'errors.generic.server'],
  ])('says so on %s', async (_name, status, data, key) => {
    api.changePassword.mockRejectedValue({ status, data });
    const { i18n } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: NEW });
    fireEvent.click(submit(i18n));

    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t(key));
  });

  it.each([
    [600, 10],
    [61, 2],
    [30, 1],
  ])(
    'says how long to wait after too many wrong passwords (%s s)',
    async (retryAfterSeconds, minutes) => {
      api.changePassword.mockRejectedValue({
        status: 429,
        data: {
          errorCode: 'PASSWORD_CHANGE_LIMIT_REACHED',
          details: { retryAfterSeconds },
        },
      });
      const { i18n } = show();

      fill(i18n, { current: OLD, next: NEW, repeat: NEW });
      fireEvent.click(submit(i18n));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n.t(k('limit'), { count: minutes }),
      );
    },
  );

  it('says to wait when the limit comes without a time', async () => {
    api.changePassword.mockRejectedValue({
      status: 429,
      data: { errorCode: 'PASSWORD_CHANGE_LIMIT_REACHED' },
    });
    const { i18n } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: NEW });
    fireEvent.click(submit(i18n));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n.t('errors.codes.PASSWORD_CHANGE_LIMIT_REACHED'),
    );
  });

  it('offers the reset by email when the account has to reset its password first', async () => {
    api.changePassword.mockRejectedValue({
      status: 409,
      data: { errorCode: 'PASSWORD_RESET_REQUIRED' },
    });
    const { i18n } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: NEW });
    fireEvent.click(submit(i18n));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(i18n.t(k('reset_required')));
    expect(
      within(alert).getByRole('link', { name: i18n.t(k('reset_action')) }),
    ).toHaveAttribute('href', '/forgot-password');
  });

  it('asks to sign in again when the server does not know the session, and signs out', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ logout });
    api.changePassword.mockRejectedValue({
      status: 409,
      data: { errorCode: 'SESSION_NOT_KNOWN' },
    });
    const { i18n } = show();

    fill(i18n, { current: OLD, next: NEW, repeat: NEW });
    fireEvent.click(submit(i18n));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(i18n.t('errors.codes.SESSION_NOT_KNOWN'));
    fireEvent.click(
      within(alert).getByRole('button', { name: i18n.t(k('sign_in_again')) }),
    );
    expect(logout).toHaveBeenCalledWith(
      undefined,
      expect.stringMatching(/^\/accounts\/login/),
    );
  });

  it('clears what was typed when cancelled', () => {
    const { i18n } = show();
    fill(i18n, { current: OLD });

    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('common.cancel') }),
    );
    fireEvent.click(screen.getByRole('button', { name: i18n.t(k('open')) }));

    expect(screen.getByLabelText(i18n.t(k('current')))).toHaveValue('');
  });
});
