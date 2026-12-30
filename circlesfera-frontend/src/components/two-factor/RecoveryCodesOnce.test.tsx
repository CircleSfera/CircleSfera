import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNativeApp } from '../../services/mediaGrants';
import { renderWithProviders } from '../../test/test-utils';
import { RecoveryCodesOnce } from './RecoveryCodesOnce';

vi.mock('react-hot-toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../../services/mediaGrants', () => ({ isNativeApp: vi.fn() }));

const CODES = ['abcde-23456', 'fghij-23456'];
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));

describe('RecoveryCodesOnce', () => {
  const writeText = vi.fn();
  const onSaved = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isNativeApp).mockReturnValue(false);
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    renderWithProviders(<RecoveryCodesOnce codes={CODES} onSaved={onSaved} />);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows every code, and that they are shown only now', () => {
    expect(
      screen.getAllByRole('listitem').map((item) => item.textContent),
    ).toEqual(CODES);
    expect(screen.getByText(/we won't show them again/)).toBeInTheDocument();
  });

  it('copies them, one a line, and says so', async () => {
    press('Copy');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Codes copied'),
    );
    expect(writeText).toHaveBeenCalledWith('abcde-23456\nfghij-23456');
  });

  it('says what to do when they cannot be copied', async () => {
    writeText.mockRejectedValue(new Error('denied'));

    press('Copy');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't copy the codes. Write them down on paper.",
      ),
    );
  });

  it('keeps them in a text file', async () => {
    let file: Blob | undefined;
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation((blob) => {
        file = blob as Blob;
        return 'blob:codes';
      });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
    let saved: { href: string; name: string } | undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved = { href: this.href, name: this.download };
    });

    press('Download');

    expect(create).toHaveBeenCalledTimes(1);
    expect(saved).toEqual({
      href: 'blob:codes',
      name: 'circlesfera-recovery-codes.txt',
    });
    await expect(file?.text()).resolves.toBe(
      'CircleSfera recovery codes. Each one works once.\n\nabcde-23456\nfghij-23456\n',
    );
    expect(revoke).toHaveBeenCalledWith('blob:codes');
  });

  it('goes on once the person says they are saved', () => {
    press("I've saved them");

    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

it('offers only to copy them in the apps, where a file has nowhere to go', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  vi.mocked(isNativeApp).mockReturnValue(true);
  renderWithProviders(<RecoveryCodesOnce codes={CODES} onSaved={vi.fn()} />);

  press('Copy');
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  vi.unstubAllGlobals();
  expect(
    screen.queryByRole('button', { name: 'Download' }),
  ).not.toBeInTheDocument();
});
