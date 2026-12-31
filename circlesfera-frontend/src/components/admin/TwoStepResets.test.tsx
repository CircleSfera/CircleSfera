import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/staff.en.json';
import { adminApi } from '../../services/admin.service';
import { adminAuthApi } from '../../services/admin-auth.service';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import { renderWithProviders } from '../../test/test-utils';
import TwoStepResets from './TwoStepResets';

vi.mock('../../services/admin.service', () => ({
  adminApi: {
    getUserSignIns: vi.fn(),
    startTwoStepReset: vi.fn(),
    stopTwoStepReset: vi.fn(),
  },
}));
vi.mock('../../services/admin-auth.service', () => ({
  adminAuthApi: { stepUp: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const TEXT = en.admin.two_step_reset;
const api = vi.mocked(adminApi);
const NOTE = 'Said the month the account was made';

const reset = (over: object = {}) => ({
  id: 'reset-1',
  state: 'WAITING',
  checks: ['DATE_OF_BIRTH', 'LAST_PAYMENT'],
  note: 'Said the plan paid in January',
  createdAt: '2027-03-01T09:00:00.000Z',
  confirmBy: '2027-03-02T09:00:00.000Z',
  endsAt: '2027-03-04T10:00:00.000Z',
  endedAt: null,
  endedBy: null,
  startedBy: 'Marta',
  ...over,
});
const signIns = (...given: object[]) =>
  api.getUserSignIns.mockResolvedValue({
    data: given.map((over, i) => ({
      id: `sign-in-${i + 1}`,
      email: `ana${i + 1}@example.com`,
      isTwoFactorEnabled: true,
      usernames: [`ana${i + 1}`],
      hasDateOfBirth: true,
      reset: null,
      ...over,
    })),
  } as never);
const staff = (...permissions: string[]) =>
  vi.spyOn(useAdminAuthStore.getState(), 'hasPermission').mockImplementation(
    // Read by the component from the store itself.
    ((asked: string) => permissions.includes(asked)) as never,
  );
const open = () => renderWithProviders(<TwoStepResets userId="user-1" />);
const startButton = () => screen.findByRole('button', { name: TEXT.start });

async function filled() {
  fireEvent.click(await startButton());
  const dialog = within(await screen.findByRole('dialog'));
  const send = dialog.getByRole('button', { name: TEXT.start_confirm });
  const born = dialog.getByLabelText(TEXT.date_of_birth);
  fireEvent.change(born, { target: { value: '1990-01-15' } });
  fireEvent.change(dialog.getByLabelText(TEXT.note), {
    target: { value: `  ${NOTE} ` },
  });
  return { dialog, send, born };
}

describe('TwoStepResets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    staff('users.read', 'users.write');
    signIns({});
    api.startTwoStepReset.mockResolvedValue({} as never);
    api.stopTwoStepReset.mockResolvedValue({} as never);
  });

  it('sends the date the person gave, what was checked and the note', async () => {
    open();
    const { dialog, send } = await filled();
    expect(dialog.getByText(/ana1@example.com/)).toBeInTheDocument();
    expect(send).toBeDisabled();
    fireEvent.click(dialog.getByLabelText(TEXT.check.RECENT_ACTIVITY));
    fireEvent.click(send);

    await waitFor(() =>
      expect(api.startTwoStepReset).toHaveBeenCalledWith(
        'user-1',
        'sign-in-1',
        {
          dateOfBirth: '1990-01-15',
          checks: ['RECENT_ACTIVITY'],
          note: NOTE,
        },
      ),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(TEXT.started_toast),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The state is read again.
    expect(api.getUserSignIns).toHaveBeenCalledTimes(2);
  });

  it('does not send it without the date of birth, whatever else was checked, which is typed and not ticked', async () => {
    open();
    const { dialog, send, born } = await filled();
    expect(dialog.getAllByRole('checkbox')).toHaveLength(3);
    expect(
      dialog.queryByLabelText(TEXT.check.DATE_OF_BIRTH),
    ).not.toBeInTheDocument();
    for (const box of dialog.getAllByRole('checkbox')) fireEvent.click(box);
    expect(send).toBeEnabled();

    fireEvent.change(born, { target: { value: '' } });
    expect(send).toBeDisabled();
    expect(born).toBeRequired();
  });

  it('asks for the passkeys to go too only where there are, and only if it is ticked', async () => {
    signIns({ passkeys: 2 });
    open();
    const { dialog, send } = await filled();
    fireEvent.click(dialog.getByLabelText(TEXT.check.LAST_PAYMENT));
    const box = dialog.getByLabelText(/do not recognise the 2 passkeys/);
    expect(box).toHaveAccessibleDescription(TEXT.remove_passkeys_hint);
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    fireEvent.click(send);

    await waitFor(() =>
      expect(api.startTwoStepReset).toHaveBeenCalledWith(
        'user-1',
        'sign-in-1',
        expect.objectContaining({ removesPasskeys: true }),
      ),
    );
  });

  it('does not say that they can object once they did', async () => {
    signIns({ passkeys: 1, isObjected: true });
    open();
    const { dialog } = await filled();
    expect(dialog.getByLabelText(TEXT.remove_passkeys_one)).toBeVisible();
    expect(
      dialog.queryByText(TEXT.remove_passkeys_hint),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['SETTINGS', TEXT.ended_by.SETTINGS],
    ['ACCOUNT_DELETION', TEXT.ended_by.ACCOUNT_DELETION],
  ])('says what stopped it: %s', async (endedBy, said) => {
    signIns({ reset: reset({ state: 'STOPPED', endedBy }) });
    open();
    expect(await screen.findByText(new RegExp(said))).toBeVisible();
  });

  it('says that somebody in the account objected, until another one goes on', async () => {
    const stopped = { state: 'STOPPED', endedBy: 'SETTINGS' };
    signIns(
      {
        isObjected: true,
        reset: reset({ ...stopped, removesPasskeys: true }),
      },
      { isObjected: true, reset: reset({ removesPasskeys: true }) },
    );
    open();

    expect(await screen.findAllByText(TEXT.objected)).toHaveLength(1);
    expect(screen.getAllByText(TEXT.removes_passkeys)).toHaveLength(2);
  });

  it('says that the date is not the one of the account without saying either, and keeps the dialog to correct it', async () => {
    api.startTwoStepReset.mockRejectedValue({
      status: 409,
      data: { errorCode: 'SECOND_STEP_RESET_CHECK_FAILED' },
    });
    open();
    const { dialog, send, born } = await filled();
    fireEvent.click(dialog.getByLabelText(TEXT.check.LAST_PAYMENT));
    fireEvent.click(send);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The date of birth is not the one of the account. Do not tell the person which one is wrong.',
      ),
    );
    expect(born).toHaveValue('1990-01-15');
  });

  it('says until when no other date is taken', async () => {
    api.startTwoStepReset.mockRejectedValue({
      status: 409,
      data: {
        errorCode: 'SECOND_STEP_RESET_CHECKS_SPENT',
        details: { until: '2027-03-02T10:00:00.000Z' },
      },
    });
    open();
    const { dialog, send } = await filled();
    fireEvent.click(dialog.getByLabelText(TEXT.check.LAST_PAYMENT));
    fireEvent.click(send);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/can't be tried again until March 2, 2027/),
      ),
    );
  });

  it('asks for no date of birth in the note', async () => {
    open();
    const { dialog } = await filled();

    expect(
      dialog.getByText(/Do not write the date of birth here/),
    ).toBeInTheDocument();
    expect(
      dialog.getByLabelText(TEXT.note).getAttribute('placeholder'),
    ).not.toMatch(/birth/);
  });

  it('says that it cannot be started for an account without a date of birth, in place of the button', async () => {
    signIns(
      { hasDateOfBirth: false },
      { hasDateOfBirth: false, isTwoFactorEnabled: false },
      { hasDateOfBirth: false, reset: reset() },
    );
    open();

    expect(await screen.findAllByText(/has no date of birth/)).toHaveLength(1);
    expect(
      screen.queryByRole('button', { name: TEXT.start }),
    ).not.toBeInTheDocument();
    // One that goes on can be stopped all the same.
    expect(screen.getByRole('button', { name: TEXT.stop })).toBeEnabled();
  });

  it('asks for the code of the staff member when the server does, and goes on by itself', async () => {
    api.startTwoStepReset.mockRejectedValueOnce({
      status: 401,
      data: { message: 'ADMIN_STEP_UP_REQUIRED' },
    });
    vi.mocked(adminAuthApi.stepUp).mockResolvedValue({} as never);
    open();
    const { dialog, send } = await filled();
    fireEvent.click(dialog.getByLabelText(TEXT.check.LAST_PAYMENT));
    fireEvent.click(send);

    const code = await screen.findByPlaceholderText('000000');
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.submit(code.closest('form') as HTMLFormElement);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(TEXT.started_toast),
    );
    expect(api.startTwoStepReset).toHaveBeenCalledTimes(2);
  });

  it('says why it cannot be done, and keeps what was written', async () => {
    api.startTwoStepReset.mockRejectedValue({
      status: 409,
      data: { errorCode: 'SECOND_STEP_RESET_STAFF' },
    });
    open();
    const { dialog, send } = await filled();
    fireEvent.click(dialog.getByLabelText(TEXT.check.LAST_PAYMENT));
    fireEvent.click(send);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "This person has staff access, so it can't be done from here.",
      ),
    );
    expect(dialog.getByLabelText(TEXT.note)).toHaveValue(`  ${NOTE} `);
  });

  it('shows one that goes on, who asked and what was checked, and stops it', async () => {
    signIns({ reset: reset() });
    open();

    expect(await screen.findByText(/will be turned off on/)).toHaveTextContent(
      /Mar 4, 2027/,
    );
    expect(screen.getByText(/Asked by Marta/)).toBeInTheDocument();
    expect(screen.getByText('Date of birth · Last payment')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: TEXT.start }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: TEXT.stop }));
    await waitFor(() =>
      expect(api.stopTwoStepReset).toHaveBeenCalledWith('user-1', 'reset-1'),
    );
    expect(toast.success).toHaveBeenCalledWith(TEXT.stopped_toast);
  });

  it('says how one ended and lets another start while the second step is on', async () => {
    const endedAt = '2027-03-03T10:00:00.000Z';
    signIns(
      { reset: reset({ state: 'STOPPED', endedAt, endedBy: 'SECOND_STEP' }) },
      {
        isTwoFactorEnabled: false,
        reset: reset({ state: 'DONE', endedAt, startedBy: null }),
      },
      {
        isTwoFactorEnabled: false,
        reset: reset({ state: 'STOPPED', endedAt, endedBy: 'NOT_TOLD' }),
      },
    );
    open();
    expect(
      await screen.findByText(/We don't know that our email reached them/),
    ).toBeInTheDocument();

    expect(
      await screen.findByText(/They used their app, a code or a passkey/),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Turned off on/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: TEXT.start })).toHaveLength(1);
    expect(
      screen.queryByRole('button', { name: TEXT.stop }),
    ).not.toBeInTheDocument();
  });

  it('only shows it to whoever cannot change accounts', async () => {
    staff('users.read');
    signIns({ reset: reset() }, {});
    open();

    expect(await screen.findByText('ana1@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says so when they cannot be read', async () => {
    api.getUserSignIns.mockRejectedValue(new Error('down'));
    open();
    expect(await screen.findByText(TEXT.load_error)).toBeInTheDocument();
  });
});
