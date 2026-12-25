import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveRecording } from '../../services/liveRecordings';
import { renderWithProviders } from '../../test/test-utils';
import LiveRecordingChoice from './LiveRecordingChoice';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  share: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../services/liveRecordings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/liveRecordings')>()),
  liveRecordingsApi: api,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast }));

const recording = (over: Partial<LiveRecording> = {}): LiveRecording => ({
  id: 's1',
  title: 'Hello',
  audience: 'EVERYONE',
  startedAt: '2026-10-27T10:00:00Z',
  endedAt: '2026-10-27T11:00:00Z',
  recordingStatus: 'READY',
  recordingDurationMs: 3_600_000,
  replayUrl: '/uploads/x/master.m3u8',
  thumbnailUrl: null,
  publishedAt: null,
  postId: null,
  daysLeft: 30,
  ...over,
});

describe('LiveRecordingChoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.share.mockResolvedValue({ publishedAt: 'now', postId: 'p1' });
    api.remove.mockResolvedValue({ success: true });
  });

  it('shows nothing where the live was not recorded at all', async () => {
    api.get.mockResolvedValue(recording({ recordingStatus: 'NONE' }));
    const { container } = renderWithProviders(
      <LiveRecordingChoice streamId="s1" />,
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('s1'));
    expect(container).toBeEmptyDOMElement();
  });

  it('says the recording is being prepared, with no choice yet', async () => {
    api.get.mockResolvedValue(recording({ recordingStatus: 'PROCESSING' }));
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    expect(
      await screen.findByText(/Your recording is being prepared/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['SKIPPED_LIMIT', /too many lives were being recorded/],
    ['FAILED', /couldn’t be recorded/],
  ] as const)('says why a live was not recorded (%s)', async (status, line) => {
    api.get.mockResolvedValue(recording({ recordingStatus: status }));
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    expect(await screen.findByText(line)).toBeInTheDocument();
  });

  const press = (name: string, within?: HTMLElement) =>
    fireEvent.click(
      within
        ? (Array.from(within.querySelectorAll('button')).find(
            (button) => button.textContent === name,
          ) as HTMLButtonElement)
        : screen.getByRole('button', { name }),
    );

  it('shares a ready recording as a post, with the words the host leaves, and leads to it', async () => {
    api.get.mockResolvedValue(recording());
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    expect(await screen.findByText(/for 30 days/)).toBeInTheDocument();
    press('Share');
    const words = await screen.findByLabelText('Caption');
    expect(words).toHaveValue('Hello');
    fireEvent.change(words, { target: { value: ' Our first live ' } });
    press('Share', screen.getByRole('dialog'));
    expect(
      await screen.findByText('Shared on your profile.'),
    ).toBeInTheDocument();
    expect(api.share).toHaveBeenCalledWith('s1', 'Our first live');
    expect(screen.getByRole('link', { name: 'See post' })).toHaveAttribute(
      'href',
      '/p/p1',
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('downloads it as one video', async () => {
    api.get.mockResolvedValue(recording());
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    const link = await screen.findByRole('link', { name: 'Download' });
    expect(link).toHaveAttribute('href', '/uploads/x.mp4');
    expect(link).toHaveAttribute('download');
  });

  it('does not offer to share a live that was for close friends', async () => {
    api.get.mockResolvedValue(recording({ audience: 'CLOSE_FRIENDS' }));
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    expect(
      await screen.findByText(/only for your close friends/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Download' })).toBeVisible();
  });

  it('deletes a ready recording once confirmed', async () => {
    api.get.mockResolvedValue(recording({ daysLeft: null }));
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    await screen.findByText(/for 30 days/);
    press('Delete');
    expect(api.remove).not.toHaveBeenCalled();
    press('Delete', await screen.findByRole('dialog'));
    expect(await screen.findByText('Recording deleted.')).toBeInTheDocument();
    expect(api.remove).toHaveBeenCalledWith('s1');
  });

  it('says so when a choice fails', async () => {
    api.get.mockResolvedValue(recording());
    api.share.mockRejectedValue(new Error('down'));
    api.remove.mockRejectedValue(new Error('down'));
    renderWithProviders(<LiveRecordingChoice streamId="s1" />);
    await screen.findByText(/for 30 days/);
    press('Share');
    const dialog = await screen.findByRole('dialog');
    press('Share', dialog);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'It couldn’t be shared. Try again.',
      ),
    );
    // Why, when the server says it.
    api.share.mockRejectedValue({
      status: 403,
      data: { errorCode: 'CONTENT_POSTING_DISABLED' },
    });
    press('Share', dialog);
    await waitFor(() =>
      expect(toast.error).toHaveBeenLastCalledWith(
        'Posting is turned off right now.',
      ),
    );
    // Its words are still there to try again.
    expect(screen.getByLabelText('Caption')).toHaveValue('Hello');
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    press('Delete');
    press('Delete', await screen.findByRole('dialog'));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The recording couldn’t be deleted. Try again.',
      ),
    );
  });
});
