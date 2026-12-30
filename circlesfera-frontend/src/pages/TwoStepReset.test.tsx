import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../locales/en.json';
import { authApi } from '../services/auth.service';
import { renderWithProviders } from '../test/test-utils';
import TwoStepReset from './TwoStepReset';

vi.mock('../services/auth.service', () => ({
  authApi: {
    openTwoStepResetLink: vi.fn(),
    confirmTwoStepReset: vi.fn(),
    stopTwoStepResetByLink: vi.fn(),
  },
}));

const TEXT = en.auth.two_step_reset;
const until = '2027-03-04T10:00:00.000Z';
const refused = (status: number, errorCode: string) => ({
  status,
  data: { errorCode },
});
const INVALID = refused(400, 'SECOND_STEP_RESET_LINK_INVALID');

const open = (url = '/accounts/two-step-reset?token=the-token') =>
  renderWithProviders(<TwoStepReset />, {
    routerProps: { initialEntries: [url] },
  });
const linkIs = (state: 'UNCONFIRMED' | 'WAITING') =>
  vi
    .mocked(authApi.openTwoStepResetLink)
    .mockResolvedValue({ data: { state, until } } as never);
const title = (name: string) => screen.findByRole('heading', { name });
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const password = () => screen.getByLabelText(TEXT.password);

describe('TwoStepReset', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    linkIs('UNCONFIRMED');
    vi.mocked(authApi.stopTwoStepResetByLink).mockResolvedValue({} as never);
  });

  it('neither confirms nor stops anything by being opened', async () => {
    open();
    await title(TEXT.confirm_title);

    expect(authApi.openTwoStepResetLink).toHaveBeenCalledWith('the-token');
    expect(authApi.confirmTwoStepReset).not.toHaveBeenCalled();
    expect(authApi.stopTwoStepResetByLink).not.toHaveBeenCalled();
  });

  it('is confirmed with the password, and says when it will be and how to stop it', async () => {
    vi.mocked(authApi.confirmTwoStepReset).mockResolvedValue({
      data: { state: 'WAITING', until },
    } as never);
    open();
    await title(TEXT.confirm_title);
    expect(screen.getByRole('button', { name: TEXT.confirm })).toBeDisabled();

    fireEvent.change(password(), { target: { value: 'MyPassword1!' } });
    press(TEXT.confirm);

    await title(TEXT.waiting_title);
    expect(authApi.confirmTwoStepReset).toHaveBeenCalledWith(
      'the-token',
      'MyPassword1!',
    );
    expect(screen.getByText(/turned off on .*March/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: TEXT.stop })).toBeEnabled();
  });

  it('says a wrong password is not right, empties the box and can be tried again', async () => {
    vi.mocked(authApi.confirmTwoStepReset).mockRejectedValue(
      refused(400, 'CURRENT_PASSWORD_INCORRECT'),
    );
    open();
    await title(TEXT.confirm_title);
    fireEvent.change(password(), { target: { value: 'wrong' } });
    press(TEXT.confirm);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.errors.codes.CURRENT_PASSWORD_INCORRECT,
    );
    expect(password()).toHaveValue('');
  });

  it.each(['UNCONFIRMED', 'WAITING'] as const)(
    'is stopped without a password while it is %s',
    async (state) => {
      linkIs(state);
      open();
      await screen.findByRole('button', { name: TEXT.stop });
      press(TEXT.stop);

      await title(TEXT.stopped_title);
      expect(authApi.stopTwoStepResetByLink).toHaveBeenCalledWith('the-token');
      expect(
        screen.queryByRole('button', { name: TEXT.stop }),
      ).not.toBeInTheDocument();
    },
  );

  it('says the link no longer works when it does not, or ended while the page was open', async () => {
    vi.mocked(authApi.openTwoStepResetLink).mockRejectedValue(INVALID);
    const { unmount } = open();
    await title(TEXT.invalid_title);
    unmount();

    linkIs('WAITING');
    vi.mocked(authApi.stopTwoStepResetByLink).mockRejectedValue(INVALID);
    open();
    await screen.findByRole('button', { name: TEXT.stop });
    press(TEXT.stop);
    await title(TEXT.invalid_title);
  });

  it('says the same without a token, and asks the server nothing', async () => {
    open('/accounts/two-step-reset');
    await title(TEXT.invalid_title);
    expect(authApi.openTwoStepResetLink).not.toHaveBeenCalled();
  });

  it('can be tried again when the server could not be asked', async () => {
    vi.mocked(authApi.openTwoStepResetLink).mockRejectedValueOnce(
      new Error('Network Error'),
    );
    open();
    await title(TEXT.load_failed_title);
    press(TEXT.retry);
    await title(TEXT.confirm_title);
    await waitFor(() =>
      expect(authApi.openTwoStepResetLink).toHaveBeenCalledTimes(2),
    );
  });
});
