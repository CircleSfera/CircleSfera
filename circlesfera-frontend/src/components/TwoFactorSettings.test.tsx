import { startAuthentication } from '@simplewebauthn/browser';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { leaveScreen } from '../hooks/useLeaveGuard';
import en from '../locales/en.json';
import { authApi } from '../services/auth.service';
import { passkeyApi } from '../services/passkey.service';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import type { ProfileWithUser } from '../types';
import { TwoFactorSettings } from './TwoFactorSettings';

vi.mock('../services/auth.service', () => ({
  authApi: {
    generate2fa: vi.fn(),
    enable2fa: vi.fn(),
    disable2fa: vi.fn(),
    get2faStatus: vi.fn(),
    makeRecoveryCodes: vi.fn(),
    stopTwoStepReset: vi.fn(),
  },
}));

vi.mock('../services/passkey.service', () => ({
  passkeyApi: { listPasskeys: vi.fn(), getStepUpOptions: vi.fn() },
}));

vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: vi.fn() }));

vi.mock('../stores/authStore', () => ({
  useAuthStore: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

// How the API client gives the refusal of a code to the screen.
const wrongCode = {
  status: 400,
  data: {
    message: 'Invalid authentication code',
    errorCode: 'TWO_FACTOR_CODE_INVALID',
  },
};
const WRONG_CODE_TEXT = en.errors.codes.TWO_FACTOR_CODE_INVALID;
const NO_CONNECTION_TEXT = en.errors.generic.network;

const me: ProfileWithUser = {
  id: 'me-1',
  userId: 'user-me',
  username: 'me',
  fullName: 'Me',
  bio: null,
  avatar: null,
  standardUrl: null,
  thumbnailUrl: null,
  website: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  user: {
    id: 'user-me',
    email: 'me@example.com',
    isTwoFactorEnabled: false,
    createdAt: new Date(),
  },
};

const CODES = ['abcde-23456', 'fghij-23456'];
const left = (recoveryCodesLeft: number) =>
  vi.mocked(authApi.get2faStatus).mockResolvedValue({
    data: { isTwoFactorEnabled: true, recoveryCodesLeft },
  } as never);

const setProfile = vi.fn();

/** Opens the set-up and says who the person is with their password. */
function setUp() {
  fireEvent.click(
    screen.getByRole('button', { name: en.settings.security['2fa'].setup_btn }),
  );
  fireEvent.change(
    screen.getByLabelText(en.settings.signIns.current_password),
    { target: { value: 'the-password' } },
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: en.settings.security['2fa'].proof.confirm,
    }),
  );
}

function mockAuth(profile: ProfileWithUser = me) {
  vi.mocked(useAuthStore).mockImplementation((selector) =>
    selector({
      profile,
      isAuthenticated: true,
      isCreatorModeActive: false,
      isSessionChecked: true,
      isCheckingSession: false,
      setCreatorMode: vi.fn(),
      setAuthenticated: vi.fn(),
      setProfile,
      logout: vi.fn().mockResolvedValue(undefined),
      checkSession: vi.fn().mockResolvedValue(undefined),
    }),
  );
}

describe('TwoFactorSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth();
    left(10);
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue({ data: [] } as never);
    vi.mocked(authApi.generate2fa).mockResolvedValue({
      data: {
        secret: 'SECRET',
        qrCodeDataUrl: 'data:image/png;base64,qr',
      },
    } as never);
  });

  describe('about to be taken off for whoever lost it', () => {
    const TEXT = en.settings.security['2fa'].reset;
    const resetIs = (reset: object | null) =>
      vi.mocked(authApi.get2faStatus).mockResolvedValue({
        data: { isTwoFactorEnabled: true, recoveryCodesLeft: 3, reset },
      } as never);
    const on = () =>
      mockAuth({
        ...me,
        user: { ...me.user, isTwoFactorEnabled: true } as never,
      });
    const stop = () => screen.queryByRole('button', { name: TEXT.stop });

    it.each([
      ['WAITING', TEXT.title, /will be turned off on .*March/],
      ['UNCONFIRMED', TEXT.asked_title, /nobody confirms it before .*March/],
    ])('says so while it is %s, and stops it', async (state, title, says) => {
      on();
      resetIs({ state, until: '2027-03-04T10:00:00.000Z' });
      vi.mocked(authApi.stopTwoStepReset).mockResolvedValue({} as never);
      renderWithProviders(<TwoFactorSettings />);

      expect(await screen.findByText(says)).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
      resetIs(null);
      fireEvent.click(stop() as HTMLElement);

      await waitFor(() => expect(stop()).not.toBeInTheDocument());
      expect(authApi.stopTwoStepReset).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith(TEXT.stopped);
    });

    it('says when there was nothing left to stop, and reads it again', async () => {
      on();
      resetIs({ state: 'WAITING', until: '2027-03-04T10:00:00.000Z' });
      vi.mocked(authApi.stopTwoStepReset).mockRejectedValue({
        status: 409,
        data: { errorCode: 'SECOND_STEP_RESET_ENDED' },
      });
      renderWithProviders(<TwoFactorSettings />);
      await screen.findByText(TEXT.title);
      resetIs(null);
      fireEvent.click(stop() as HTMLElement);

      await waitFor(() => expect(stop()).not.toBeInTheDocument());
      expect(toast.error).toHaveBeenCalledWith(
        en.errors.codes.SECOND_STEP_RESET_ENDED,
      );
    });

    const until = '2027-03-04T10:00:00.000Z';
    it.each([
      ['WAITING', TEXT.title_passkeys, /all passkeys removed on .*March/],
      [
        'UNCONFIRMED',
        TEXT.asked_title_passkeys,
        /remove all passkeys\. If nobody confirms it before/,
      ],
    ])(
      'says that the passkeys go too while it is %s, and with the second step off as well',
      async (state, title, says) => {
        mockAuth();
        resetIs({ state, until, removesPasskeys: true, canStop: true });
        renderWithProviders(<TwoFactorSettings />);

        expect(await screen.findByText(says)).toHaveTextContent(
          TEXT.if_not_you,
        );
        expect(screen.getByRole('heading', { name: title })).toBeVisible();
        vi.mocked(authApi.stopTwoStepReset).mockResolvedValue({} as never);
        fireEvent.click(stop() as HTMLElement);
        await waitFor(() =>
          expect(toast.success).toHaveBeenCalledWith(TEXT.stopped_passkeys),
        );
      },
    );

    it('says what is left to do, with no button, once support went on after an objection', async () => {
      on();
      resetIs({
        state: 'WAITING',
        until,
        removesPasskeys: true,
        canStop: false,
      });
      renderWithProviders(<TwoFactorSettings />);

      expect(
        await screen.findByText(/change your password to stop it/),
      ).toBeInTheDocument();
      expect(stop()).not.toBeInTheDocument();
    });

    it('says nothing while there is none', async () => {
      on();
      resetIs(null);
      renderWithProviders(<TwoFactorSettings />);

      await screen.findByText(/3 unused codes left/);
      expect(screen.queryByText(TEXT.title)).not.toBeInTheDocument();
    });
  });

  it('uses catalog copy, not English fallbacks as the source of truth', () => {
    const { i18n } = renderWithProviders(<TwoFactorSettings />);

    expect(i18n!.t('settings.security.2fa.title')).toBe(
      'Two-step verification',
    );
    expect(
      screen.getByRole('heading', {
        name: i18n!.t('settings.security.2fa.title'),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('settings.security.2fa.status_disabled')),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: i18n!.t('settings.security.2fa.setup_btn'),
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Verificación en dos pasos'),
    ).not.toBeInTheDocument();
  });

  it('labels the authenticator QR from the catalog', async () => {
    const { i18n } = renderWithProviders(<TwoFactorSettings />);

    setUp();

    await waitFor(() => {
      expect(
        screen.getByAltText(i18n!.t('settings.security.2fa.qr_alt')),
      ).toBeInTheDocument();
    });
    expect(i18n!.t('settings.security.2fa.qr_alt')).toBe(
      'Authenticator QR code',
    );
    expect(screen.queryByAltText('2FA QR Code')).not.toBeInTheDocument();
  });

  it('uses Spanish catalog copy', () => {
    const { i18n } = renderWithProviders(<TwoFactorSettings />, { lng: 'es' });

    expect(i18n!.t('settings.security.2fa.title')).toBe(
      'Verificación en dos pasos',
    );
    expect(
      screen.getByRole('heading', {
        name: i18n!.t('settings.security.2fa.title'),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: i18n!.t('settings.security.2fa.setup_btn'),
      }),
    ).toBeInTheDocument();
  });

  const code = () => screen.getByRole('textbox', { name: '6-digit code' });

  describe('turning it on', () => {
    async function showQr() {
      renderWithProviders(<TwoFactorSettings />);
      setUp();
      await screen.findByAltText('Authenticator QR code');
    }

    it('makes no QR code before the person says who they are', async () => {
      renderWithProviders(<TwoFactorSettings />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Set Up Authenticator App' }),
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: en.settings.security['2fa'].proof.confirm,
        }),
      );

      expect(await screen.findByRole('alert')).toHaveTextContent(
        en.settings.signIns.current_password_required,
      );
      expect(authApi.generate2fa).not.toHaveBeenCalled();

      // Closed, nothing is set up.
      fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
    });

    it('makes it with the password, and says why it was refused', async () => {
      vi.mocked(authApi.generate2fa).mockRejectedValueOnce({
        status: 400,
        data: { errorCode: 'SIGN_IN_PROOF_INVALID' },
      });
      renderWithProviders(<TwoFactorSettings />);
      setUp();

      expect(await screen.findByRole('alert')).toHaveTextContent(
        en.errors.codes.SIGN_IN_PROOF_INVALID,
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: en.settings.security['2fa'].proof.confirm,
        }),
      );
      await screen.findByAltText('Authenticator QR code');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(authApi.generate2fa).toHaveBeenLastCalledWith({
        currentPassword: 'the-password',
      });
    });

    it('ends when the password is changed: its code would never be right', async () => {
      const { rerender } = renderWithProviders(
        <TwoFactorSettings passwordVersion={0} />,
      );
      setUp();
      await screen.findByAltText('Authenticator QR code');

      rerender(<TwoFactorSettings passwordVersion={1} />);

      expect(
        screen.queryByAltText('Authenticator QR code'),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Set Up Authenticator App' }),
      ).toBeInTheDocument();
    });

    it('says there is no connection, and can be closed', async () => {
      onlineManager.setOnline(false);
      onTestFinished(() => onlineManager.setOnline(true));
      vi.mocked(authApi.generate2fa).mockRejectedValue(
        Object.assign(new Error('offline'), { isNetworkError: true }),
      );
      renderWithProviders(<TwoFactorSettings />);
      setUp();

      expect(await screen.findByRole('alert')).toHaveTextContent(
        NO_CONNECTION_TEXT,
      );
      fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
    });

    it('makes it with a passkey, for whoever has one', async () => {
      vi.mocked(passkeyApi.listPasskeys).mockResolvedValue({
        data: [{ id: 'pk-1' }],
      } as never);
      vi.mocked(passkeyApi.getStepUpOptions).mockResolvedValue({
        data: { challenge: 's' },
      } as never);
      vi.mocked(startAuthentication)
        .mockRejectedValueOnce(new Error('cancelled'))
        .mockResolvedValue({ id: 'cred' } as never);
      renderWithProviders(<TwoFactorSettings />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Set Up Authenticator App' }),
      );
      const TEXT = en.settings.passkey_settings.proof;
      const use = await screen.findByRole('button', { name: TEXT.use_passkey });

      fireEvent.click(use);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        TEXT.passkey_error,
      );
      fireEvent.click(use);

      await screen.findByAltText('Authenticator QR code');
      expect(vi.mocked(authApi.generate2fa).mock.calls).toEqual([
        [{ passkeyAssertion: { id: 'cred' } }],
      ]);
    });

    it('shows the recovery codes made with it, once, until the person says they are saved', async () => {
      vi.mocked(authApi.enable2fa).mockResolvedValue({
        data: { recoveryCodes: CODES },
      } as never);
      // The screen follows what is written in the store.
      setProfile.mockImplementationOnce((profile) => mockAuth(profile));
      await showQr();
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      expect(await screen.findByText('abcde-23456')).toBeInTheDocument();
      expect(screen.getByText('fghij-23456')).toBeInTheDocument();
      // Nothing else to press meanwhile.
      expect(
        screen.queryByRole('button', { name: 'Turn off verification' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: "I've saved them" }));

      expect(screen.queryByText('abcde-23456')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Turn off verification' }),
      ).toBeInTheDocument();
    });

    it('sends the typed code and says it is on', async () => {
      vi.mocked(authApi.enable2fa).mockResolvedValue({
        data: { recoveryCodes: CODES },
      } as never);
      await showQr();

      fireEvent.change(code(), { target: { value: '12a34 56' } });
      expect(code()).toHaveValue('123456');
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          'Two-step verification is on',
        ),
      );
      expect(authApi.enable2fa).toHaveBeenCalledWith({ code: '123456' });
      expect(
        screen.queryByAltText('Authenticator QR code'),
      ).not.toBeInTheDocument();
    });

    it('does not send a code that is not six digits', async () => {
      await showQr();

      fireEvent.change(code(), { target: { value: '123' } });

      expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled();
      fireEvent.submit(code());
      expect(authApi.enable2fa).not.toHaveBeenCalled();
    });

    it.each([
      ['the code is wrong', wrongCode, WRONG_CODE_TEXT],
      ['there is no connection', { isNetworkError: true }, NO_CONNECTION_TEXT],
    ])('says so when %s, and keeps the QR', async (_, refusal, text) => {
      vi.mocked(authApi.enable2fa).mockRejectedValue(refusal);
      await showQr();

      fireEvent.change(code(), { target: { value: '000000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text));
      expect(screen.getByAltText('Authenticator QR code')).toBeInTheDocument();
    });

    it('begins again when the set-up was ended from elsewhere', async () => {
      vi.mocked(authApi.enable2fa).mockRejectedValue({
        status: 409,
        data: { errorCode: 'TWO_FACTOR_SETUP_ENDED' },
      });
      await showQr();
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      expect(
        await screen.findByRole('button', { name: 'Set Up Authenticator App' }),
      ).toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledWith(
        en.errors.codes.TWO_FACTOR_SETUP_ENDED,
      );
    });

    it('can be left before it is turned on', async () => {
      await showQr();

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(
        screen.queryByAltText('Authenticator QR code'),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Set Up Authenticator App' }),
      ).toBeInTheDocument();
    });

    it('says it is on already when it was turned on elsewhere, and shows it as on', async () => {
      vi.mocked(authApi.generate2fa).mockRejectedValue({
        status: 409,
        data: { errorCode: 'TWO_FACTOR_ALREADY_ON' },
      });
      renderWithProviders(<TwoFactorSettings />);

      setUp();

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          en.errors.codes.TWO_FACTOR_ALREADY_ON,
        ),
      );
      expect(setProfile).toHaveBeenCalledWith({
        ...me,
        user: { ...me.user, isTwoFactorEnabled: true },
      });
    });

    it('tells to make the codes when the server gives none, as one from before them', async () => {
      vi.mocked(authApi.enable2fa).mockResolvedValue({
        data: { message: 'on' },
      } as never);
      vi.mocked(authApi.get2faStatus).mockRejectedValue({ status: 404 });
      setProfile.mockImplementationOnce((profile) => mockAuth(profile));
      await showQr();
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      await waitFor(() => expect(authApi.get2faStatus).toHaveBeenCalled());
      expect(
        await screen.findByText(/You have no recovery codes. Make yours/),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Make my codes' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: "I've saved them" }),
      ).not.toBeInTheDocument();
    });

    it('shows how many codes are left when it was on already, and not the QR', async () => {
      vi.mocked(authApi.enable2fa).mockRejectedValue({
        status: 409,
        data: { errorCode: 'TWO_FACTOR_ALREADY_ON' },
      });
      setProfile.mockImplementationOnce((profile) => mockAuth(profile));
      await showQr();
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      expect(await screen.findByText(/You have 10 unused/)).toBeInTheDocument();
      expect(
        screen.queryByAltText('Authenticator QR code'),
      ).not.toBeInTheDocument();
    });

    it('says so when the QR cannot be made', async () => {
      vi.mocked(authApi.generate2fa).mockRejectedValue(new Error('down'));
      renderWithProviders(<TwoFactorSettings />);

      setUp();

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "We couldn't create the QR code. Try again.",
      );
    });
  });

  const on: ProfileWithUser = {
    ...me,
    user: { ...me.user!, isTwoFactorEnabled: true },
  };

  describe('the recovery codes', () => {
    const button = (name: string) => screen.getByRole('button', { name });

    beforeEach(() => mockAuth(on));

    it('are not spoken of while it is off', async () => {
      mockAuth();
      left(0);
      renderWithProviders(<TwoFactorSettings />);

      await waitFor(() => expect(authApi.get2faStatus).toHaveBeenCalled());
      expect(screen.queryByText('Recovery codes')).not.toBeInTheDocument();
    });

    it.each([
      [7, /You have 7 unused codes left.*didn't save them, make new ones/],
      [1, /You have 1 unused code left.*didn't save it, make new ones/],
    ])('says how many are left: %i', async (count, text) => {
      left(count);
      renderWithProviders(<TwoFactorSettings />);

      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(button('Make new codes')).toBeInTheDocument();
    });

    it('tells whoever has none to make theirs', async () => {
      left(0);
      renderWithProviders(<TwoFactorSettings />);

      expect(
        await screen.findByText(/You have no recovery codes. Make yours/),
      ).toBeInTheDocument();
      expect(button('Make my codes')).toBeInTheDocument();
    });

    it('says so when how many are left cannot be read, and never that there are none', async () => {
      vi.mocked(authApi.get2faStatus).mockRejectedValue(new Error('down'));
      renderWithProviders(<TwoFactorSettings />);

      expect(
        await screen.findByText(/We couldn't check how many codes/),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/You have no recovery codes/),
      ).not.toBeInTheDocument();
    });

    it('are made again with a current code, and shown once', async () => {
      left(3);
      vi.mocked(authApi.makeRecoveryCodes).mockResolvedValue({
        data: { recoveryCodes: CODES },
      } as never);
      renderWithProviders(<TwoFactorSettings />);
      await screen.findByText(/You have 3 unused/);
      left(2);

      fireEvent.click(button('Make new codes'));
      expect(button('Make codes')).toBeDisabled();
      // Another recovery code is not enough to make new ones.
      expect(
        screen.queryByRole('button', { name: 'Use a recovery code' }),
      ).not.toBeInTheDocument();
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(button('Make codes'));

      expect(await screen.findByText('abcde-23456')).toBeInTheDocument();
      expect(authApi.makeRecoveryCodes).toHaveBeenCalledWith({
        code: '123456',
      });
      fireEvent.click(button("I've saved them"));
      expect(screen.getByText(/You have 2 unused/)).toBeInTheDocument();
    });

    const makeThem = () => {
      fireEvent.click(button('Make new codes'));
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(button('Make codes'));
    };

    it('do not hide a request that goes on to remove the passkeys', async () => {
      vi.mocked(authApi.get2faStatus).mockResolvedValue({
        data: {
          isTwoFactorEnabled: true,
          recoveryCodesLeft: 2,
          reset: {
            state: 'WAITING',
            until: '2027-03-04T10:00:00.000Z',
            removesPasskeys: true,
            canStop: true,
          },
        },
      } as never);
      vi.mocked(authApi.makeRecoveryCodes).mockResolvedValue({
        data: { recoveryCodes: CODES },
      } as never);
      renderWithProviders(<TwoFactorSettings />);
      const title = en.settings.security['2fa'].reset.title_passkeys;
      await screen.findByText(title);
      makeThem();
      await screen.findByText('abcde-23456');
      fireEvent.click(button("I've saved them"));

      expect(await screen.findByText(title)).toBeInTheDocument();
    });

    it('keep their count when one asked for before arrives late', async () => {
      let answer: (value: unknown) => void = () => {};
      left(2);
      vi.mocked(authApi.get2faStatus).mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }) as never,
      );
      vi.mocked(authApi.makeRecoveryCodes).mockResolvedValue({
        data: { recoveryCodes: CODES },
      } as never);
      renderWithProviders(<TwoFactorSettings />);
      makeThem();
      await screen.findByText('abcde-23456');

      await act(async () =>
        answer({ data: { isTwoFactorEnabled: true, recoveryCodesLeft: 7 } }),
      );

      fireEvent.click(button("I've saved them"));
      expect(await screen.findByText(/You have 2 unused/)).toBeInTheDocument();
    });

    it('keep the person on the screen until they arrive, and let go when they do not', async () => {
      const closes = () =>
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      let refuse: (reason: unknown) => void = () => {};
      vi.mocked(authApi.makeRecoveryCodes).mockReturnValue(
        new Promise((_, reject) => {
          refuse = reject;
        }),
      );
      const leave = vi.fn();
      renderWithProviders(<TwoFactorSettings />);
      expect(closes()).toBe(true);
      makeThem();

      await waitFor(() => expect(closes()).toBe(false));
      leaveScreen(leave);
      expect(leave).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        "Wait a moment: we're making your codes.",
        { id: 'codes-coming' },
      );

      refuse(wrongCode);
      await waitFor(() => expect(closes()).toBe(true));
      leaveScreen(leave);
      expect(leave).toHaveBeenCalledTimes(1);
    });

    it('stay as they were when the code is wrong, or the form is left', async () => {
      vi.mocked(authApi.makeRecoveryCodes).mockRejectedValue(wrongCode);
      renderWithProviders(<TwoFactorSettings />);

      fireEvent.click(button('Make new codes'));
      fireEvent.change(code(), { target: { value: '000000' } });
      fireEvent.click(button('Make codes'));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(WRONG_CODE_TEXT),
      );
      fireEvent.click(button('Cancel'));
      expect(button('Make new codes')).toBeInTheDocument();
      expect(screen.queryByText('abcde-23456')).not.toBeInTheDocument();
    });
  });

  describe('turning it off', () => {
    // The button that opens the form, or the one that sends it: never both.
    const off = () =>
      screen.getByRole('button', { name: /^Turn off( verification)?$/ });

    beforeEach(() => mockAuth(on));

    it('asks for a current code before anything is sent', () => {
      renderWithProviders(<TwoFactorSettings />);
      expect(
        screen.getByText('On. We also ask for a code when you sign in.'),
      ).toBeInTheDocument();

      fireEvent.click(off());

      expect(code()).toBeInTheDocument();
      expect(
        screen.getByText(/Enter a code from your authenticator app/),
      ).toBeInTheDocument();
      expect(off()).toBeDisabled();
      expect(authApi.disable2fa).not.toHaveBeenCalled();
    });

    it('offers no new setup while it is on', () => {
      renderWithProviders(<TwoFactorSettings />);

      expect(
        screen.queryByRole('button', { name: 'Set Up Authenticator App' }),
      ).not.toBeInTheDocument();
      expect(authApi.generate2fa).not.toHaveBeenCalled();
    });

    it('sends the code and says it is off', async () => {
      vi.mocked(authApi.disable2fa).mockResolvedValue({ data: {} } as never);
      renderWithProviders(<TwoFactorSettings />);

      fireEvent.click(off());
      fireEvent.change(code(), { target: { value: '654321' } });
      fireEvent.click(off());

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          'Two-step verification is off',
        ),
      );
      expect(authApi.disable2fa).toHaveBeenCalledWith({ code: '654321' });
      expect(
        screen.queryByRole('textbox', { name: '6-digit code' }),
      ).not.toBeInTheDocument();
    });

    it.each([
      ['a wrong code', wrongCode, WRONG_CODE_TEXT],
      [
        'no reason given',
        { status: 400, data: {} },
        "We couldn't turn off two-step verification. Try again.",
      ],
    ])(
      'keeps the form and explains a refusal with %s',
      async (_, refusal, message) => {
        vi.mocked(authApi.disable2fa).mockRejectedValue(refusal);
        renderWithProviders(<TwoFactorSettings />);

        fireEvent.click(off());
        fireEvent.change(code(), { target: { value: '000000' } });
        fireEvent.click(off());

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
        expect(code()).toBeInTheDocument();
      },
    );

    const recoveryBox = () =>
      screen.getByRole('textbox', { name: 'Recovery code' });

    it('takes a recovery code from whoever lost the phone, as it is written', async () => {
      vi.mocked(authApi.disable2fa).mockResolvedValue({ data: {} } as never);
      renderWithProviders(<TwoFactorSettings />);

      fireEvent.click(off());
      fireEvent.click(
        screen.getByRole('button', { name: 'Use a recovery code' }),
      );
      expect(off()).toBeDisabled();
      fireEvent.change(recoveryBox(), { target: { value: 'ABCDE 23456' } });
      fireEvent.click(off());

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          'Two-step verification is off',
        ),
      );
      expect(authApi.disable2fa).toHaveBeenCalledWith({
        recoveryCode: 'ABCDE 23456',
      });
    });

    it('says a wrong recovery code is not right in its own words, and goes back to the app', async () => {
      vi.mocked(authApi.disable2fa).mockRejectedValue(wrongCode);
      renderWithProviders(<TwoFactorSettings />);

      fireEvent.click(off());
      fireEvent.click(
        screen.getByRole('button', { name: 'Use a recovery code' }),
      );
      fireEvent.change(recoveryBox(), { target: { value: 'abcde-23456' } });
      fireEvent.click(off());

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          en.settings.security['2fa'].recovery.invalid,
        ),
      );
      expect(recoveryBox()).toHaveValue('abcde-23456');
      fireEvent.click(
        screen.getByRole('button', { name: 'Use the code from the app' }),
      );
      expect(code()).toHaveValue('');
    });

    it('can be left without turning anything off', () => {
      renderWithProviders(<TwoFactorSettings />);

      fireEvent.click(off());
      fireEvent.change(code(), { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(
        screen.queryByRole('textbox', { name: '6-digit code' }),
      ).not.toBeInTheDocument();
      expect(authApi.disable2fa).not.toHaveBeenCalled();
      fireEvent.click(off());
      expect(code()).toHaveValue('');
    });
  });
});
