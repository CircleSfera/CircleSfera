import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi, profileApi, uploadApi } from '../../services';
import { renderWithProviders } from '../../test/test-utils';
import ProfileSettings from './ProfileSettings';

const device = { native: false, biometric: true as boolean | 'fails' };
const security = { enabled: false, set: vi.fn() };
const session = { setProfile: vi.fn() };
const picker = { handled: false, pick: vi.fn() };

vi.mock('../../services', () => ({
  authApi: { resendVerification: vi.fn() },
  profileApi: {
    getMyProfile: vi.fn(),
    updateProfile: vi.fn(),
    checkUsername: vi.fn(),
  },
  uploadApi: { upload: vi.fn() },
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => device.native },
}));
vi.mock('@capgo/capacitor-native-biometric', () => ({
  NativeBiometric: {
    isAvailable: () =>
      device.biometric === 'fails'
        ? Promise.reject(new Error('no sensor'))
        : Promise.resolve({ isAvailable: device.biometric }),
  },
}));
vi.mock('../../stores/authStore', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ setProfile: session.setProfile }),
}));
vi.mock('../../stores/securityStore', () => ({
  useSecurityStore: (selector: (s: unknown) => unknown) =>
    selector({
      isBiometricEnabled: security.enabled,
      setBiometricEnabled: security.set,
    }),
}));
vi.mock('../../utils/nativeFilePicker', () => ({
  pickNativeImage: (...args: unknown[]) => {
    picker.pick(...args);
    return Promise.resolve(picker.handled);
  },
}));
vi.mock('../../hooks/useDebounce', () => ({
  useDebounce: <T,>(callback: T) => callback,
}));
vi.mock('../../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const api = { auth: vi.mocked(authApi), profile: vi.mocked(profileApi) };
const upload = vi.mocked(uploadApi);

const mine = (over: object = {}) => ({
  id: 'p-1',
  username: 'ana',
  fullName: 'Ana Ruiz',
  bio: 'Photographer',
  website: 'https://ana.example',
  accountType: 'PERSONAL',
  accentColor: null,
  avatar: null,
  verificationLevel: 'BASIC',
  emailConfirmed: true,
  ...over,
});

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
}
const show = async (profile: object = mine()) => {
  api.profile.getMyProfile.mockResolvedValue({ data: profile } as never);
  const view = renderWithProviders(
    <>
      <ProfileSettings />
      <Where />
    </>,
  );
  await waitFor(() =>
    expect(screen.getByLabelText('Display Name')).toHaveValue(
      (profile as { fullName: string }).fullName,
    ),
  );
  return view;
};
const save = () => screen.getByRole('button', { name: 'Save Profile Changes' });
const USERNAME_INVALID =
  'Use 3–30 letters, numbers, dots or underscores, with no dot at the start or end and no two dots in a row.';
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fileInput = () =>
  document.querySelector('input[type="file"]') as HTMLInputElement;
const choose = (file = new File(['x'], 'me.png', { type: 'image/png' })) =>
  fireEvent.change(fileInput(), { target: { files: [file] } });

describe('ProfileSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    device.native = false;
    device.biometric = true;
    security.enabled = false;
    picker.handled = false;
    // The server keeps what was saved: asked again, it answers it.
    api.profile.updateProfile.mockImplementation(((data: object) => {
      const saved = { ...mine(), ...data };
      api.profile.getMyProfile.mockResolvedValue({ data: saved } as never);
      return Promise.resolve({ data: saved });
    }) as never);
    api.profile.checkUsername.mockResolvedValue({
      data: { available: true },
    } as never);
    api.auth.resendVerification.mockResolvedValue({} as never);
    upload.upload.mockResolvedValue({
      data: { url: 'https://cdn.test/new.jpg' },
    } as never);
  });

  it('fills the form with the profile, with nothing to save yet', async () => {
    await show();

    expect(screen.getByLabelText('Username')).toHaveValue('ana');
    expect(screen.getByLabelText('Bio')).toHaveValue('Photographer');
    expect(screen.getByLabelText('Website')).toHaveValue('https://ana.example');
    expect(screen.getByText('12/300')).toBeInTheDocument();
    expect(screen.getByText('@ana')).toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(screen.queryByText('Email not verified')).not.toBeInTheDocument();
    expect(screen.queryByText('Company')).not.toBeInTheDocument();
    expect(screen.queryByText('Biometric Lock')).not.toBeInTheDocument();
  });

  it('saves the changed name, bio and site, and says so', async () => {
    await show();

    type('Display Name', 'Ana R.');
    type('Bio', 'New words');
    type('Website', 'https://new.example');
    expect(save()).toBeEnabled();
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith({
        fullName: 'Ana R.',
        bio: 'New words',
        accountType: 'PERSONAL',
        website: 'https://new.example',
      }),
    );
    expect(
      await screen.findByText('Profile Updated Successfully'),
    ).toBeInTheDocument();
    expect(session.setProfile).toHaveBeenCalledWith(
      expect.objectContaining({ fullName: 'Ana R.' }),
    );
    await waitFor(() => expect(save()).toBeDisabled());
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it('a name and bio longer than the limits, kept from before, do not stop saving the rest', async () => {
    const longName = 'N'.repeat(60);
    const longBio = 'B'.repeat(320);
    await show(mine({ fullName: longName, bio: longBio }));

    type('Website', 'https://new.example');
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith({
        accountType: 'PERSONAL',
        website: 'https://new.example',
      }),
    );
  });

  it('a team editor is told the profile is edited by the owner or an administrator', async () => {
    api.profile.getMyProfile.mockResolvedValue({
      data: mine({ memberRole: 'EDITOR' }),
    } as never);
    const { i18n } = renderWithProviders(<ProfileSettings />);
    expect(
      await screen.findByText(i18n!.t('settings.team.editor_no_profile')),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Bio')).not.toBeInTheDocument();
  });

  it('a team administrator edits the profile but never sees or sends its kind', async () => {
    await show(mine({ memberRole: 'ADMINISTRATOR', accountType: 'BUSINESS' }));
    expect(screen.queryByText('Account Type')).not.toBeInTheDocument();

    type('Bio', 'Team words');
    fireEvent.click(save());

    await waitFor(() => expect(api.profile.updateProfile).toHaveBeenCalled());
    const sent = api.profile.updateProfile.mock.calls[0][0] as object;
    expect(sent).not.toHaveProperty('accountType');
    expect(sent).toMatchObject({ bio: 'Team words' });
  });

  it('sends no site when it is emptied or only spaces', async () => {
    await show();

    type('Website', '   ');
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ website: null }),
      ),
    );
  });

  it('does not take the email for unverified after a save, whose answer does not say', async () => {
    // The save answers the fields of the Profile only.
    api.profile.updateProfile.mockResolvedValue({
      data: { id: 'p-1', username: 'ana', fullName: 'Ana R.', bio: '' },
    } as never);
    const { queryClient } = await show();
    // Nothing more arrives from the server for the rest of this case.
    api.profile.getMyProfile.mockReturnValue(new Promise(() => {}) as never);

    type('Display Name', 'Ana R.');
    fireEvent.click(save());

    await waitFor(() =>
      expect(session.setProfile).toHaveBeenCalledWith(
        expect.objectContaining({ fullName: 'Ana R.', emailConfirmed: true }),
      ),
    );
    expect(
      (
        queryClient.getQueryData(['myProfile']) as {
          data: { emailConfirmed?: boolean };
        }
      ).data.emailConfirmed,
    ).toBe(true);
  });

  it('warns when the bio is near its limit', async () => {
    await show();

    type('Bio', 'a'.repeat(279));
    expect(screen.getByText('279/300')).toHaveClass('text-white/60');
    type('Bio', 'a'.repeat(280));
    expect(screen.getByText('280/300')).toHaveClass('text-brand-secondary');
  });

  it('checks a new username, drops what it cannot hold, and moves to the new address once saved', async () => {
    await show();

    type('Username', 'ana ruiz!');
    expect(screen.getByLabelText('Username')).toHaveValue('anaruiz');
    await waitFor(() =>
      expect(api.profile.checkUsername).toHaveBeenCalledWith('anaruiz'),
    );
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ username: 'anaruiz' }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/anaruiz'),
    );
  });

  it('does not save a username that is taken, too short or could not be checked', async () => {
    await show();

    api.profile.checkUsername.mockResolvedValue({
      data: { available: false },
    } as never);
    type('Username', 'eva');
    expect(
      await screen.findByText('@eva is already taken.'),
    ).toBeInTheDocument();
    expect(save()).toBeDisabled();

    type('Username', 'ev');
    expect(
      await screen.findByText('Username must be at least 3 characters'),
    ).toBeInTheDocument();
    expect(api.profile.checkUsername).toHaveBeenCalledTimes(1);
    expect(save()).toBeDisabled();

    api.profile.checkUsername.mockRejectedValue(new Error('no'));
    type('Username', 'evaa');
    expect(
      await screen.findByText('Error checking username'),
    ).toBeInTheDocument();
    expect(save()).toBeDisabled();

    // Back to its own name: nothing to check, nothing to save.
    type('Username', 'ana');
    await waitFor(() =>
      expect(
        screen.queryByText('Error checking username'),
      ).not.toBeInTheDocument(),
    );
    expect(save()).toBeDisabled();
  });

  it('says a refused name is not valid when the reason is its shape', async () => {
    await show();
    api.profile.checkUsername.mockResolvedValue({
      data: { available: false },
    } as never);

    type('Username', 'a'.repeat(31));
    expect(await screen.findByText(USERNAME_INVALID)).toBeInTheDocument();
  });

  // As the server: no dot at the start or the end, no two dots in a row.
  it.each(['.ana', 'anaruiz.', 'ana..ruiz'])(
    'does not take %s as a new name, without asking the server',
    async (name) => {
      await show();

      type('Username', name);
      expect(await screen.findByText(USERNAME_INVALID)).toBeInTheDocument();
      expect(api.profile.checkUsername).not.toHaveBeenCalled();
      expect(save()).toBeDisabled();
    },
  );

  it('lets a Profile already called ana. save its other fields', async () => {
    await show(mine({ username: 'ana.' }));

    type('Display Name', 'Ana R.');
    expect(screen.queryByText(USERNAME_INVALID)).not.toBeInTheDocument();
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ fullName: 'Ana R.' }),
      ),
    );
    expect(api.profile.checkUsername).not.toHaveBeenCalled();
  });

  // A lookup that answers after the name was edited again speaks of a name
  // no longer in the field: it changes nothing.
  describe('a lookup answering after the name changed', () => {
    const pendingLookup = () => {
      let answer!: (value: unknown) => void;
      let fail!: (error: unknown) => void;
      api.profile.checkUsername.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }) as never,
      );
      return {
        answer: (available: boolean) => answer({ data: { available } }),
        fail: () => fail(new Error('late')),
      };
    };
    const lookupOut = () =>
      waitFor(() =>
        expect(api.profile.checkUsername).toHaveBeenCalledWith('evaruiz'),
      );

    it('leaves a breaking name refused when the lookup of the name before says available', async () => {
      await show();
      const lookup = pendingLookup();
      type('Username', 'evaruiz');
      await lookupOut();

      type('Username', 'evaruiz.');
      expect(await screen.findByText(USERNAME_INVALID)).toBeInTheDocument();
      lookup.answer(true);

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.getByText(USERNAME_INVALID)).toBeInTheDocument();
      expect(screen.queryByText(/is available/)).not.toBeInTheDocument();
      expect(save()).toBeDisabled();
    });

    it.each([
      ['says taken', (l: ReturnType<typeof pendingLookup>) => l.answer(false)],
      ['fails', (l: ReturnType<typeof pendingLookup>) => l.fail()],
    ])(
      'says nothing of the own name it went back to when the lookup before it %s',
      async (_, late) => {
        await show();
        const lookup = pendingLookup();
        type('Username', 'evaruiz');
        await lookupOut();

        type('Username', 'ana');
        await new Promise((resolve) => setTimeout(resolve, 600));
        late(lookup);

        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(screen.queryByText(/already taken/)).not.toBeInTheDocument();
        expect(
          screen.queryByText('Error checking username'),
        ).not.toBeInTheDocument();
      },
    );
  });

  // As the server: its own name in other case is not a new name.
  it('lets a Profile called Ana. change only the case of its name, to ana.', async () => {
    await show(mine({ username: 'Ana.' }));

    type('Username', 'ana.');
    await waitFor(() => expect(save()).toBeEnabled());
    expect(screen.queryByText(USERNAME_INVALID)).not.toBeInTheDocument();
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ username: 'ana.' }),
      ),
    );
    expect(api.profile.checkUsername).not.toHaveBeenCalled();
  });

  it('says why saving failed and keeps what was typed', async () => {
    api.profile.updateProfile.mockRejectedValue({ status: 400, data: {} });
    await show();

    type('Display Name', 'Ana R.');
    fireEvent.click(save());

    expect(
      await screen.findByText('Could not save changes'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Display Name')).toHaveValue('Ana R.');
    expect(session.setProfile).not.toHaveBeenCalled();
  });

  it('changes the account type', async () => {
    await show();

    fireEvent.click(screen.getByRole('button', { name: /Creator/ }));
    fireEvent.click(save());

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ accountType: 'CREATOR' }),
      ),
    );
  });

  it('keeps the profile colour for the plans that include it', async () => {
    await show();

    const colours = screen.getByRole('radiogroup', { name: 'Profile colour' });
    expect(
      within(colours).getByRole('radio', { name: 'CircleSfera purple' }),
    ).toBeChecked();
    expect(within(colours).getByRole('radio', { name: 'Blue' })).toBeDisabled();
    expect(
      screen.getByText(
        'The profile colour comes with the Premium, Elite Creator and Business plans.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
      'href',
      '/pricing',
    );

    // Saving something else sends no colour at all.
    type('Display Name', 'Ana R.');
    fireEvent.click(save());
    await waitFor(() => expect(api.profile.updateProfile).toHaveBeenCalled());
    expect(api.profile.updateProfile.mock.calls[0][0]).not.toHaveProperty(
      'accentColor',
    );
  });

  it('offers the colour by what the plan includes, not by the badge: Premium has a verified badge', async () => {
    await show(mine({ verificationLevel: 'VERIFIED', canChooseColour: true }));

    const colours = screen.getByRole('radiogroup', { name: 'Profile colour' });
    expect(
      within(colours).getByRole('radio', { name: 'Blue' }),
    ).not.toBeDisabled();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });

  it('keeps the colour for an elite badge whose plan no longer includes it', async () => {
    await show(mine({ verificationLevel: 'ELITE', canChooseColour: false }));

    const colours = screen.getByRole('radiogroup', { name: 'Profile colour' });
    expect(within(colours).getByRole('radio', { name: 'Blue' })).toBeDisabled();
  });

  it('chooses a colour, and goes back to the one of the app', async () => {
    await show(
      mine({
        verificationLevel: 'ELITE',
        canChooseColour: true,
        accentColor: 'teal',
      }),
    );

    const colours = screen.getByRole('radiogroup', { name: 'Profile colour' });
    expect(within(colours).getByRole('radio', { name: 'Teal' })).toBeChecked();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();

    fireEvent.click(within(colours).getByRole('radio', { name: 'Pink' }));
    expect(within(colours).getByRole('radio', { name: 'Pink' })).toBeChecked();
    fireEvent.click(save());
    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenLastCalledWith(
        expect.objectContaining({ accentColor: 'pink' }),
      ),
    );

    fireEvent.click(
      within(colours).getByRole('radio', { name: 'CircleSfera purple' }),
    );
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenLastCalledWith(
        expect.objectContaining({ accentColor: null }),
      ),
    );
  });

  it('does not save while the email is unverified, and sends the email again once', async () => {
    await show(mine({ emailConfirmed: false }));

    expect(screen.getByText('Email not verified')).toBeInTheDocument();
    type('Display Name', 'Ana R.');
    expect(save()).toBeDisabled();
    fireEvent.submit(save().closest('form') as HTMLFormElement);
    expect(api.profile.updateProfile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    const sent = await screen.findByRole('button', { name: 'Sent!' });
    expect(sent).toBeDisabled();
    expect(api.auth.resendVerification).toHaveBeenCalledTimes(1);
  });

  it('uploads a new picture and shows it at once', async () => {
    await show();

    fireEvent.click(screen.getByRole('button', { name: 'Upload New' }));
    await waitFor(() => expect(picker.pick).toHaveBeenCalledTimes(1));
    choose();

    await waitFor(() =>
      expect(api.profile.updateProfile).toHaveBeenCalledWith({
        avatar: 'https://cdn.test/new.jpg',
      }),
    );
    const sent = upload.upload.mock.calls[0][0] as FormData;
    expect((sent.get('file') as File).name).toBe('me.png');
    await waitFor(() =>
      expect(session.setProfile).toHaveBeenCalledWith(
        expect.objectContaining({ avatar: 'https://cdn.test/new.jpg' }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Upload New' })).toBeEnabled(),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The chosen picture itself, as read from the device. Reading it has
    // its own pace: it can end after the upload has.
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Change' })
          .querySelector('img')
          ?.getAttribute('src'),
      ).toMatch(/^data:image\/png;base64,/),
    );
  });

  it('says so when the picture could not be uploaded, until the next try', async () => {
    upload.upload.mockRejectedValueOnce(new Error('too big'));
    await show();

    choose();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The picture could not be uploaded. Try again.',
    );
    // The field is left empty, so choosing the same picture counts again.
    expect(fileInput().value).toBe('');
    expect(api.profile.updateProfile).not.toHaveBeenCalled();
    expect(session.setProfile).not.toHaveBeenCalled();
    // The picture that was not saved is not left on show.
    expect(
      screen
        .getByRole('button', { name: 'Change' })
        .querySelector('img[src^="data:image/png"]'),
    ).toBeNull();

    choose();
    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(api.profile.updateProfile).toHaveBeenCalled());
  });

  it('does nothing when no picture is chosen, and leaves the choice to the device when it handles it', async () => {
    picker.handled = true;
    await show();
    // Inside a button, opening the file dialog would press that button
    // again, and it would never open.
    expect(fileInput().closest('button')).toBeNull();
    const opened = vi.spyOn(fileInput(), 'click');

    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    await waitFor(() => expect(picker.pick).toHaveBeenCalledTimes(1));
    expect(opened).not.toHaveBeenCalled();

    picker.handled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));

    fireEvent.change(fileInput(), { target: { files: [] } });
    expect(upload.upload).not.toHaveBeenCalled();
  });

  it('offers the biometric lock only on a device that has it', async () => {
    device.native = true;
    const first = await show();
    const lock = await screen.findByRole('switch', { name: 'Biometric Lock' });
    expect(lock).not.toBeChecked();
    fireEvent.click(lock);
    expect(security.set).toHaveBeenCalledWith(true);
    first.unmount();

    security.enabled = true;
    const second = await show();
    const on = await screen.findByRole('switch', { name: 'Biometric Lock' });
    expect(on).toBeChecked();
    fireEvent.click(on);
    expect(security.set).toHaveBeenLastCalledWith(false);
    second.unmount();

    device.biometric = false;
    const third = await show();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    third.unmount();

    device.biometric = 'fails';
    await show();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  describe('creator category', () => {
    it('is offered only to a Creator profile', async () => {
      await show();
      expect(screen.queryByLabelText('Category')).not.toBeInTheDocument();
    });

    it('fills in from the profile and saves the new one, or none', async () => {
      await show(mine({ accountType: 'CREATOR', creatorCategory: 'ARTIST' }));
      const field = screen.getByLabelText('Category');
      expect(field).toHaveValue('ARTIST');
      expect(save()).toBeDisabled();

      fireEvent.change(field, { target: { value: 'MUSICIAN' } });
      fireEvent.click(save());
      await waitFor(() => expect(api.profile.updateProfile).toHaveBeenCalled());
      expect(api.profile.updateProfile.mock.calls[0][0]).toMatchObject({
        creatorCategory: 'MUSICIAN',
      });
    });

    it('removes it with no category', async () => {
      await show(mine({ accountType: 'CREATOR', creatorCategory: 'ARTIST' }));
      fireEvent.change(screen.getByLabelText('Category'), {
        target: { value: '' },
      });
      fireEvent.click(save());
      await waitFor(() => expect(api.profile.updateProfile).toHaveBeenCalled());
      expect(api.profile.updateProfile.mock.calls[0][0]).toMatchObject({
        creatorCategory: null,
      });
    });
  });

  describe('business details', () => {
    const shop = (over: object = {}) =>
      mine({
        accountType: 'BUSINESS',
        businessCategory: 'CAFE_BAKERY',
        contactEmail: 'hola@shop.es',
        contactPhone: '+34600111222',
        businessPlace: {
          id: 'place-1',
          name: 'Calle Mayor 1',
          fullName: 'Calle Mayor 1, Madrid',
          latitude: 40.41,
          longitude: -3.7,
        },
        ...over,
      });

    it('are offered only to a Business profile', async () => {
      await show();
      expect(screen.queryByText('Business details')).not.toBeInTheDocument();
    });

    it('fill in from the profile, with nothing to save yet', async () => {
      await show(shop());

      expect(screen.getByLabelText('Category')).toHaveValue('CAFE_BAKERY');
      expect(screen.getByLabelText('Contact email')).toHaveValue(
        'hola@shop.es',
      );
      expect(screen.getByLabelText('Contact phone')).toHaveValue(
        '+34600111222',
      );
      expect(screen.getByText('Calle Mayor 1, Madrid')).toBeInTheDocument();
      expect(save()).toBeDisabled();
    });

    it('save only what changed, the phone without spaces', async () => {
      await show(shop());

      fireEvent.change(screen.getByLabelText('Category'), {
        target: { value: 'SHOP' },
      });
      type('Contact phone', '+34 611 222 333');
      fireEvent.click(save());

      await waitFor(() => expect(api.profile.updateProfile).toHaveBeenCalled());
      const sent = api.profile.updateProfile.mock.calls[0][0] as object;
      expect(sent).toMatchObject({
        businessCategory: 'SHOP',
        contactPhone: '+34611222333',
      });
      expect(sent).not.toHaveProperty('contactEmail');
      expect(sent).not.toHaveProperty('businessPlace');
    });

    it('will not save a phone without the country code', async () => {
      await show(shop());

      type('Contact phone', '611 222 333');

      expect(save()).toBeDisabled();
    });

    it('remove each one with an empty value, and the address with its button', async () => {
      await show(shop());

      fireEvent.change(screen.getByLabelText('Category'), {
        target: { value: '' },
      });
      type('Contact email', ' ');
      fireEvent.click(screen.getByRole('button', { name: 'Remove address' }));
      fireEvent.click(save());

      await waitFor(() =>
        expect(api.profile.updateProfile).toHaveBeenCalledWith(
          expect.objectContaining({
            businessCategory: null,
            contactEmail: null,
            businessPlace: null,
          }),
        ),
      );
    });
  });
});
