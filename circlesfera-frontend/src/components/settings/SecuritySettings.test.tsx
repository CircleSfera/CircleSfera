import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { i18n as I18nInstance } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '../../services/auth.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import SecuritySettings from './SecuritySettings';

vi.mock('../../services/auth.service', () => ({
  authApi: {
    getSessions: vi.fn(),
    revokeSession: vi.fn(),
    revokeOtherSessions: vi.fn(),
    changePassword: vi.fn(),
  },
}));
// The other sections of the page read their own services.
vi.mock('./PasskeySettings', () => ({ default: () => null }));
vi.mock('../TwoFactorSettings', () => ({ TwoFactorSettings: () => null }));

const api = vi.mocked(authApi);
const k = (key: string) => `settings.security.password.${key}`;

describe('SecuritySettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ profile: null });
    api.getSessions.mockResolvedValue({ data: [] } as never);
    api.changePassword.mockResolvedValue({
      data: { message: 'Password changed' },
    } as never);
  });

  it('reads the list of sessions again once the password is changed', async () => {
    const view = renderWithProviders(<SecuritySettings />);
    const i18n = view.i18n as I18nInstance;
    await waitFor(() => expect(api.getSessions).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: i18n.t(k('open')) }));
    for (const [key, value] of [
      ['current', 'the old password'],
      ['new', 'a brand new password'],
      ['confirm', 'a brand new password'],
    ]) {
      fireEvent.change(screen.getByLabelText(i18n.t(k(key))), {
        target: { value },
      });
    }
    fireEvent.click(screen.getByRole('button', { name: i18n.t(k('submit')) }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      i18n.t(k('success')),
    );
    await waitFor(() => expect(api.getSessions).toHaveBeenCalledTimes(2));
  });

  it('leaves the password out of a session working as a team member', async () => {
    useAuthStore.setState({
      profile: { id: 'p1', memberRole: 'EDITOR' } as never,
    });
    const view = renderWithProviders(<SecuritySettings />);
    const i18n = view.i18n as I18nInstance;
    await waitFor(() => expect(api.getSessions).toHaveBeenCalled());

    expect(
      screen.queryByRole('heading', { name: i18n.t(k('title')) }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: i18n.t(k('open')) }),
    ).not.toBeInTheDocument();
  });

  it('shows the password to the account’s own session', () => {
    useAuthStore.setState({ profile: { id: 'p1' } as never });
    const view = renderWithProviders(<SecuritySettings />);
    const i18n = view.i18n as I18nInstance;

    expect(
      screen.getByRole('button', { name: i18n.t(k('open')) }),
    ).toBeInTheDocument();
  });
});
