import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import RecordingDownload from './RecordingDownload';

const app = vi.hoisted(() => ({ native: false, saveVideo: vi.fn() }));
vi.mock('../../services/mediaGrants', async (original) => ({
  ...(await original<typeof import('../../services/mediaGrants')>()),
  isNativeApp: () => app.native,
}));
vi.mock('../../utils/saveVideo', () => ({ saveVideo: app.saveVideo }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast }));

const show = () =>
  renderWithProviders(
    <RecordingDownload replayUrl="/uploads/x/master.m3u8" className="" />,
  );

describe('RecordingDownload', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is a link to the one video on the web', () => {
    app.native = false;
    show();
    const link = screen.getByRole('link', { name: 'Download' });
    expect(link).toHaveAttribute('href', '/uploads/x.mp4');
    expect(link).toHaveAttribute('download');
  });

  it('is saved by the phone in the native apps, which says when it fails', async () => {
    app.native = true;
    app.saveVideo.mockRejectedValue(new Error('offline'));
    show();
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'It couldn’t be downloaded. Try again.',
      ),
    );
    expect(app.saveVideo).toHaveBeenCalledWith('/uploads/x.mp4');
  });
});
