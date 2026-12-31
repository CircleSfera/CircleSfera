import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import PasskeySettings from './PasskeySettings';

vi.mock('../../services', () => ({
  passkeyApi: {
    listPasskeys: vi.fn(),
    getRegistrationOptions: vi.fn(),
    verifyRegistration: vi.fn(),
    getStepUpOptions: vi.fn(),
    deletePasskey: vi.fn(),
  },
}));

vi.mock('../../utils/forgetPasskey', () => ({ forgetPasskey: vi.fn() }));

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));

import {
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { passkeyApi } from '../../services';
import { forgetPasskey } from '../../utils/forgetPasskey';

const ONE_KEY = {
  data: [
    {
      id: 'pk-1',
      credentialID: 'cred-abcdefghijklmnopqrstuvwxyz',
      transports: [],
      createdAt: '2026-01-15T00:00:00.000Z',
    },
  ],
};

/** Holds the error the screen logs, for the test to check it was logged. */
function catchLoggedError() {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  return logged;
}

type Words = { t: (key: string) => string };

const press = (i18n: Words, key: string) =>
  fireEvent.click(screen.getByRole('button', { name: i18n.t(key) }));

/** Types the password in the dialog that asks for it, and goes on. */
const confirmWith = (i18n: Words, password: string, action: string) => {
  fireEvent.change(
    screen.getByLabelText(i18n.t('settings.signIns.current_password')),
    { target: { value: password } },
  );
  press(i18n, `settings.passkey_settings.proof.${action}_confirm`);
};

const startAdding = (i18n: Words) => {
  press(i18n, 'settings.passkey_settings.add_new');
  confirmWith(i18n, 'the-password', 'add');
};

const askToRemove = async (i18n: Words) => {
  fireEvent.click(
    await screen.findByRole('button', {
      name: i18n.t('settings.passkey_settings.remove'),
    }),
  );
};

describe('PasskeySettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue({ data: [] } as never);
  });

  it('uses catalog copy, not Spanish fallbacks', async () => {
    const { i18n } = renderWithProviders(<PasskeySettings />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: i18n!.t('settings.passkey_settings.title'),
        }),
      ).toBeInTheDocument();
    });
    expect(i18n!.t('settings.passkey_settings.title')).toBe(
      'Security Keys (Passkeys)',
    );
    expect(
      screen.getByText(i18n!.t('settings.passkey_settings.empty')),
    ).toBeInTheDocument();
    expect(screen.queryByText('Biometría y Passkeys')).not.toBeInTheDocument();
    expect(
      screen.queryByText(/no tienes ninguna clave passkey/i),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['is not a list', () => Promise.resolve({ data: { message: 'ok' } })],
    ['cannot be read', () => Promise.reject(new Error('down'))],
  ])(
    'says the list could not be loaded when it %s, instead of "none", and does not offer to add one',
    async (_case, answer) => {
      vi.mocked(passkeyApi.listPasskeys).mockImplementation(answer as never);
      const logged = catchLoggedError();
      const { i18n } = renderWithProviders(<PasskeySettings />);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n!.t('settings.passkey_settings.load_error'),
      );
      expect(
        screen.queryByText(i18n!.t('settings.passkey_settings.empty')),
      ).not.toBeInTheDocument();
      for (const button of screen.getAllByRole('button')) {
        expect(button).toBeDisabled();
      }
      expect(logged).toHaveBeenCalledWith(
        'Failed to fetch passkeys:',
        expect.any(Error),
      );
    },
  );

  it('labels delete from the catalog when a key exists', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue({
      data: [
        {
          id: 'pk-1',
          credentialID: 'cred-abcdefghijklmnopqrstuvwxyz',
          transports: [],
          createdAt: '2026-01-15T00:00:00.000Z',
        },
      ],
    } as never);

    const { i18n } = renderWithProviders(<PasskeySettings />);

    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: i18n!.t('settings.passkey_settings.remove'),
        }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByTitle('Eliminar Passkey')).not.toBeInTheDocument();
  });

  it('removes one confirmed with a passkey', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockResolvedValue({
      data: { challenge: 'c', rpId: 'example.com' },
    } as never);
    vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred' } as never);
    vi.mocked(passkeyApi.deletePasskey).mockResolvedValue({
      data: { rpId: 'example.com' },
    } as never);

    const { i18n } = renderWithProviders(<PasskeySettings />);
    await askToRemove(i18n!);
    expect(passkeyApi.getStepUpOptions).not.toHaveBeenCalled();
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');

    await waitFor(() => {
      expect(passkeyApi.deletePasskey).toHaveBeenCalledWith('pk-1', {
        passkeyAssertion: { id: 'cred' },
      });
    });
    expect(startAuthentication).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'c', rpId: 'example.com' },
    });
    // The device stops offering the one removed, not the one that confirmed.
    expect(forgetPasskey).toHaveBeenCalledWith(
      'example.com',
      'cred-abcdefghijklmnopqrstuvwxyz',
    );
    await waitFor(() => {
      expect(
        screen.queryByRole('button', {
          name: i18n!.t('settings.passkey_settings.remove'),
        }),
      ).not.toBeInTheDocument();
    });
  });

  it('keeps the passkey and explains when the confirmation is cancelled', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockResolvedValue({
      data: { challenge: 'c' },
    } as never);
    vi.mocked(startAuthentication).mockRejectedValue(new Error('cancelled'));
    const logged = catchLoggedError();

    const { i18n } = renderWithProviders(<PasskeySettings />);
    await askToRemove(i18n!);
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');

    expect(
      await screen.findByText(
        i18n!.t('settings.passkey_settings.proof.passkey_error'),
      ),
    ).toBeInTheDocument();
    expect(passkeyApi.deletePasskey).not.toHaveBeenCalled();
    expect(forgetPasskey).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      'Failed to delete passkey:',
      new Error('cancelled'),
    );
  });

  describe('when the server refuses to remove it', () => {
    const removeRefusedWith = async (status: number, errorCode: string) => {
      vi.mocked(passkeyApi.listPasskeys).mockResolvedValueOnce(
        ONE_KEY as never,
      );
      vi.mocked(passkeyApi.getStepUpOptions).mockResolvedValue({
        data: { challenge: 'c' },
      } as never);
      vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred' } as never);
      vi.mocked(passkeyApi.deletePasskey).mockRejectedValue(
        Object.assign(new Error('refused'), { status, data: { errorCode } }),
      );
      catchLoggedError();
      const { i18n } = renderWithProviders(<PasskeySettings />);
      await askToRemove(i18n!);
      press(i18n!, 'settings.passkey_settings.proof.use_passkey');
      return i18n!;
    };

    it('says it is gone and reads the list again when it was already removed', async () => {
      const i18n = await removeRefusedWith(404, 'PASSKEY_NOT_FOUND');

      expect(
        await screen.findByText(i18n.t('errors.codes.PASSKEY_NOT_FOUND')),
      ).toBeInTheDocument();
      expect(
        await screen.findByText(i18n.t('settings.passkey_settings.empty')),
      ).toBeInTheDocument();
      expect(passkeyApi.listPasskeys).toHaveBeenCalledTimes(2);
    });

    it('keeps it when the passkey used to confirm is refused', async () => {
      const i18n = await removeRefusedWith(400, 'SIGN_IN_PROOF_INVALID');

      expect(
        await screen.findByText(
          i18n.t('settings.passkey_settings.proof.passkey_error'),
        ),
      ).toBeInTheDocument();
      expect(passkeyApi.listPasskeys).toHaveBeenCalledTimes(1);
    });
  });

  it('removes one with the password, for whoever has no passkey at hand', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.deletePasskey).mockResolvedValue({
      data: { rpId: 'example.com' },
    } as never);
    const { i18n } = renderWithProviders(<PasskeySettings />);

    await askToRemove(i18n!);
    confirmWith(i18n!, 'the-password', 'remove');

    expect(
      await screen.findByText(i18n!.t('settings.passkey_settings.empty')),
    ).toBeInTheDocument();
    expect(passkeyApi.deletePasskey).toHaveBeenCalledWith('pk-1', {
      currentPassword: 'the-password',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(startAuthentication).not.toHaveBeenCalled();
    expect(forgetPasskey).toHaveBeenCalledWith(
      'example.com',
      'cred-abcdefghijklmnopqrstuvwxyz',
    );
  });

  it('asks for the password before the browser is asked for a new passkey', async () => {
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText(i18n!.t('settings.passkey_settings.empty'));

    press(i18n!, 'settings.passkey_settings.add_new');
    press(i18n!, 'settings.passkey_settings.proof.add_confirm');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n!.t('settings.signIns.current_password_required'),
    );
    expect(passkeyApi.getRegistrationOptions).not.toHaveBeenCalled();
    // None to confirm with yet.
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('settings.passkey_settings.proof.use_passkey'),
      }),
    ).not.toBeInTheDocument();

    // What was missing is not asked for once it is being typed.
    fireEvent.change(
      screen.getByLabelText(i18n!.t('settings.signIns.current_password')),
      { target: { value: 'a' } },
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('adds one confirmed with another passkey of the account', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockResolvedValue({
      data: { challenge: 's' },
    } as never);
    vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred' } as never);
    vi.mocked(passkeyApi.getRegistrationOptions).mockResolvedValue({
      data: { challenge: 'r' },
    } as never);
    vi.mocked(startRegistration).mockResolvedValue({ id: 'new' } as never);
    vi.mocked(passkeyApi.verifyRegistration).mockResolvedValue({} as never);
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText('1 / 5');

    press(i18n!, 'settings.passkey_settings.add_new');
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');

    // The browser may refuse a second passkey prompt for the same press.
    await screen.findByText(
      i18n!.t('settings.passkey_settings.proof.create_text'),
    );
    expect(startRegistration).not.toHaveBeenCalled();
    // The button that had the focus is gone.
    expect(
      screen.getByRole('button', {
        name: i18n!.t('settings.passkey_settings.proof.create_confirm'),
      }),
    ).toHaveFocus();
    press(i18n!, 'settings.passkey_settings.proof.create_confirm');

    await waitFor(() =>
      expect(passkeyApi.verifyRegistration).toHaveBeenCalledWith({ id: 'new' }),
    );
    expect(passkeyApi.getRegistrationOptions).toHaveBeenCalledWith({
      passkeyAssertion: { id: 'cred' },
    });
  });

  it('asks who it is again when creating it waited too long', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockResolvedValue({
      data: { challenge: 's' },
    } as never);
    vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred' } as never);
    vi.mocked(passkeyApi.getRegistrationOptions).mockResolvedValue({
      data: { challenge: 'r' },
    } as never);
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText('1 / 5');
    press(i18n!, 'settings.passkey_settings.add_new');
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');
    await screen.findByText(
      i18n!.t('settings.passkey_settings.proof.create_text'),
    );

    const later = Date.now() + 5 * 60 * 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    onTestFinished(() => clock.mockRestore());
    press(i18n!, 'settings.passkey_settings.proof.create_confirm');

    expect(screen.getByRole('alert')).toHaveTextContent(
      i18n!.t('errors.codes.PASSKEY_NOT_ADDED'),
    );
    expect(startRegistration).not.toHaveBeenCalled();
  });

  it.each([
    ['there is no connection', { isNetworkError: true }, 'network'],
    ['there were too many tries', { status: 429 }, 'rate_limited'],
    ['the server fails', { status: 503 }, 'server'],
  ])('does not blame the passkey when %s', async (_case, shape, text) => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockRejectedValue(
      Object.assign(new Error('failed'), shape),
    );
    catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText('1 / 5');
    press(i18n!, 'settings.passkey_settings.add_new');
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n!.t(`errors.generic.${text}`),
    );
  });

  it('says why a passkey did not confirm it, also after a try with no password', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockRejectedValue(
      new Error('cancelled'),
    );
    catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await askToRemove(i18n!);
    press(i18n!, 'settings.passkey_settings.proof.remove_confirm');
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        i18n!.t('settings.passkey_settings.proof.passkey_error'),
      ),
    );
  });

  it.each([
    ['add', 'getRegistrationOptions', 'SIGN_IN_PROOF_INVALID'],
    ['add', 'getRegistrationOptions', 'PASSWORD_TRIES_SPENT'],
    ['remove', 'deletePasskey', 'SIGN_IN_PROOF_INVALID'],
    ['remove', 'deletePasskey', 'PASSWORD_RESET_REQUIRED'],
  ] as const)(
    'keeps asking and says why when the password to %s one is refused (%s, %s)',
    async (action, call, errorCode) => {
      vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
      vi.mocked(passkeyApi[call]).mockRejectedValue(
        Object.assign(new Error('refused'), {
          status: 400,
          data: { errorCode },
        }),
      );
      catchLoggedError();
      const { i18n } = renderWithProviders(<PasskeySettings />);
      await askToRemove(i18n!);
      if (action === 'add') {
        press(i18n!, 'common.cancel');
        press(i18n!, 'settings.passkey_settings.add_new');
      }
      confirmWith(i18n!, 'wrong', action);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n!.t(`errors.codes.${errorCode}`),
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(startRegistration).not.toHaveBeenCalled();
      expect(screen.getByText('1 / 5')).toBeInTheDocument();
    },
  );

  it('says nothing of a password that is being changed, until it is tried', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.deletePasskey).mockRejectedValue(
      Object.assign(new Error('refused'), {
        status: 400,
        data: { errorCode: 'SIGN_IN_PROOF_INVALID' },
      }),
    );
    catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await askToRemove(i18n!);
    confirmWith(i18n!, 'wrong', 'remove');
    await screen.findByRole('alert');

    fireEvent.change(
      screen.getByLabelText(i18n!.t('settings.signIns.current_password')),
      { target: { value: 'wrong too' } },
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Refused again for the same reason: it is said again.
    press(i18n!, 'settings.passkey_settings.proof.remove_confirm');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n!.t('errors.codes.SIGN_IN_PROOF_INVALID'),
    );
    expect(passkeyApi.deletePasskey).toHaveBeenCalledTimes(2);
  });

  it('says to sign in again when the session was closed, also with a passkey', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    vi.mocked(passkeyApi.getStepUpOptions).mockRejectedValue(
      Object.assign(new Error('refused'), {
        status: 409,
        data: { errorCode: 'SESSION_NOT_KNOWN' },
      }),
    );
    catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await askToRemove(i18n!);
    press(i18n!, 'settings.passkey_settings.proof.use_passkey');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n!.t('errors.codes.SESSION_NOT_KNOWN'),
    );
  });

  it('stays open while the answer is on its way, so a refusal is seen', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    let refuse: (error: Error) => void = () => undefined;
    vi.mocked(passkeyApi.deletePasskey).mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject;
      }) as never,
    );
    catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await askToRemove(i18n!);
    confirmWith(i18n!, 'wrong', 'remove');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Nor is another password written: the refusal is of this one.
    const password = screen.getByLabelText(
      i18n!.t('settings.signIns.current_password'),
    );
    expect(password).toHaveAttribute('readonly');

    refuse(
      Object.assign(new Error('refused'), {
        status: 400,
        data: { errorCode: 'SIGN_IN_PROOF_INVALID' },
      }),
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(password).not.toHaveAttribute('readonly');
    // Pressed again until it is heard: the key is listened to anew just after
    // the refusal is drawn.
    await waitFor(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('says what to do when the server does not accept the new passkey', async () => {
    vi.mocked(passkeyApi.getRegistrationOptions).mockResolvedValue({
      data: { challenge: 'r' },
    } as never);
    vi.mocked(startRegistration).mockResolvedValue({ id: 'new' } as never);
    vi.mocked(passkeyApi.verifyRegistration).mockRejectedValue(
      Object.assign(new Error('Challenge has expired'), {
        status: 400,
        data: { errorCode: 'PASSKEY_NOT_ADDED' },
      }),
    );
    catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText(i18n!.t('settings.passkey_settings.empty'));

    startAdding(i18n!);

    expect(
      await screen.findByText(i18n!.t('errors.codes.PASSKEY_NOT_ADDED')),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Challenge/)).not.toBeInTheDocument();
  });

  it('adds a passkey after the browser creates it and lists it', async () => {
    vi.mocked(passkeyApi.getRegistrationOptions).mockResolvedValue({
      data: { challenge: 'r' },
    } as never);
    vi.mocked(startRegistration).mockResolvedValue({ id: 'new' } as never);
    vi.mocked(passkeyApi.verifyRegistration).mockResolvedValue({
      data: { verified: true },
    } as never);
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText(i18n!.t('settings.passkey_settings.empty'));
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);

    startAdding(i18n!);

    expect(
      await screen.findByText(i18n!.t('settings.passkey_settings.success')),
    ).toBeInTheDocument();
    expect(passkeyApi.getRegistrationOptions).toHaveBeenCalledWith({
      currentPassword: 'the-password',
    });
    expect(startRegistration).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'r' },
    });
    expect(passkeyApi.verifyRegistration).toHaveBeenCalledWith({ id: 'new' });
    expect(
      await screen.findByRole('button', {
        name: i18n!.t('settings.passkey_settings.remove'),
      }),
    ).toBeInTheDocument();
  });

  it('explains a failed registration in the app language, not the browser text', async () => {
    vi.mocked(passkeyApi.getRegistrationOptions).mockResolvedValue({
      data: { challenge: 'r' },
    } as never);
    vi.mocked(startRegistration).mockRejectedValue(
      new Error('The operation either timed out or was not allowed.'),
    );
    const logged = catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText(i18n!.t('settings.passkey_settings.empty'));

    startAdding(i18n!);

    expect(
      await screen.findByText(
        i18n!.t('settings.passkey_settings.register_error'),
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/timed out/)).not.toBeInTheDocument();
    expect(passkeyApi.verifyRegistration).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      'Passkey registration error:',
      new Error('The operation either timed out or was not allowed.'),
    );
  });

  it('still shows the screen when the passkeys cannot be listed', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockRejectedValue(new Error('down'));
    const logged = catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);

    // The screen is there, and it does not claim to know how many there are.
    await screen.findByRole('alert');
    expect(
      screen.getByRole('heading', {
        name: i18n!.t('settings.passkey_settings.title'),
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('0 / 5')).not.toBeInTheDocument();
    expect(logged).toHaveBeenCalledWith(
      'Failed to fetch passkeys:',
      new Error('down'),
    );
  });

  it('shows how many passkeys the account has out of the limit', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue(ONE_KEY as never);
    renderWithProviders(<PasskeySettings />);

    expect(await screen.findByText('1 / 5')).toBeInTheDocument();
  });

  it('does not offer another passkey at the limit and says why', async () => {
    vi.mocked(passkeyApi.listPasskeys).mockResolvedValue({
      data: Array.from({ length: 5 }, (_, i) => ({
        ...ONE_KEY.data[0],
        id: `pk-${i}`,
        credentialID: `cred-${i}-abcdefghijklmnop`,
      })),
    } as never);
    const { i18n } = renderWithProviders(<PasskeySettings />);

    expect(
      await screen.findByText(
        i18n!.t('settings.passkey_settings.limit_reached', { max: 5 }),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: i18n!.t('settings.passkey_settings.add_new'),
      }),
    ).toBeDisabled();
  });

  it('explains the limit when the server refuses another passkey', async () => {
    vi.mocked(passkeyApi.getRegistrationOptions).mockRejectedValue(
      Object.assign(new Error('Passkey limit reached'), {
        status: 409,
        data: { errorCode: 'PASSKEY_LIMIT_REACHED', details: { max: 5 } },
      }),
    );
    const logged = catchLoggedError();
    const { i18n } = renderWithProviders(<PasskeySettings />);
    await screen.findByText(i18n!.t('settings.passkey_settings.empty'));

    startAdding(i18n!);

    expect(
      await screen.findByText(
        i18n!.t('settings.passkey_settings.limit_reached', { max: 5 }),
      ),
    ).toBeInTheDocument();
    expect(startRegistration).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      'Passkey registration error:',
      expect.objectContaining({ message: 'Passkey limit reached' }),
    );
  });

  describe('what the device can do', () => {
    const device = (answer?: () => Promise<boolean>) =>
      vi.stubGlobal(
        'PublicKeyCredential',
        answer
          ? { isUserVerifyingPlatformAuthenticatorAvailable: answer }
          : undefined,
      );
    const badge = (i18n: { t: (key: string) => string }) =>
      screen.queryByText(
        i18n.t('settings.passkey_settings.biometric_available'),
      );

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('says so when the device can check a fingerprint or a face', async () => {
      device(() => Promise.resolve(true));
      const { i18n } = renderWithProviders(<PasskeySettings />);

      await waitFor(() => expect(badge(i18n!)).toBeInTheDocument());
    });

    it.each([
      ['says it cannot', () => Promise.resolve(false)],
      ['cannot be asked', () => Promise.reject(new Error('blocked'))],
    ])('does not say so when the device %s', async (_case, answer) => {
      const asked = vi.fn(answer);
      device(asked);
      const { i18n } = renderWithProviders(<PasskeySettings />);

      await waitFor(() => expect(asked).toHaveBeenCalled());
      await screen.findByText(i18n!.t('settings.passkey_settings.empty'));
      expect(badge(i18n!)).not.toBeInTheDocument();
    });

    it('does not say so in a browser without passkeys', async () => {
      device();
      const { i18n } = renderWithProviders(<PasskeySettings />);

      await screen.findByText(i18n!.t('settings.passkey_settings.empty'));
      expect(badge(i18n!)).not.toBeInTheDocument();
    });
  });
});
