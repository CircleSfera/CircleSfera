import { onlineManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveRecording } from '../../services/liveRecordings';
import { renderWithProviders } from '../../test/test-utils';
import ProfileLives from './ProfileLives';

const api = vi.hoisted(() => ({
  listMine: vi.fn(),
  listPublished: vi.fn(),
  publish: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../services/liveRecordings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/liveRecordings')>()),
  liveRecordingsApi: api,
}));
const reports = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services')>()),
  reportsApi: reports,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast }));
vi.mock('../common/HlsVideoPlayer', () => ({
  default: (props: { hlsUrl?: string; 'aria-label'?: string }) => (
    <div role="img" aria-label={props['aria-label']} data-src={props.hlsUrl} />
  ),
}));

const HOST = { username: 'ana', avatar: null };

const recording = (over: Partial<LiveRecording> = {}): LiveRecording => ({
  id: 's1',
  title: 'Morning chat',
  startedAt: '2026-10-27T10:00:00Z',
  endedAt: '2026-10-27T11:00:00Z',
  recordingStatus: 'READY',
  recordingDurationMs: 125_000,
  replayUrl: '/uploads/x/master.m3u8',
  thumbnailUrl: '/uploads/x/thumb.jpg',
  publishedAt: '2026-10-27T11:05:00Z',
  daysLeft: null,
  ...over,
});

describe('ProfileLives', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listMine.mockResolvedValue([]);
    api.listPublished.mockResolvedValue({ data: [], nextCursor: null });
    api.publish.mockResolvedValue({ publishedAt: 'now' });
    api.remove.mockResolvedValue({ success: true });
  });

  it("lists another Profile's published lives, and plays one upright", async () => {
    api.listPublished.mockResolvedValue({
      data: [recording()],
      nextCursor: null,
    });
    renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );

    const tile = await screen.findByRole('button', {
      name: 'Play Morning chat',
    });
    expect(within(tile).getByText('2:05')).toBeInTheDocument();
    expect(api.listMine).not.toHaveBeenCalled();
    expect(api.listPublished).toHaveBeenCalledWith('p2', undefined);

    fireEvent.click(tile);
    const player = await screen.findByLabelText('Recording of the live');
    expect(player).toHaveAttribute('data-src', '/uploads/x/master.m3u8');
    const screenOfIt = screen.getByRole('dialog', { name: 'Morning chat' });
    expect(within(screenOfIt).getByText('ana')).toBeInTheDocument();
    expect(within(screenOfIt).getByText('/ 2:05')).toBeInTheDocument();

    fireEvent.change(within(screenOfIt).getByRole('slider'), {
      target: { value: '48' },
    });
    expect(within(screenOfIt).getByText('0:48')).toBeInTheDocument();

    fireEvent.keyDown(screenOfIt, { key: 'Escape' });
    expect(
      screen.queryByLabelText('Recording of the live'),
    ).not.toBeInTheDocument();
  });

  it('lets whoever watches another’s recording report it, and nobody their own', async () => {
    reports.create.mockResolvedValue({});
    api.listPublished.mockResolvedValue({
      data: [recording()],
      nextCursor: null,
    });
    const other = renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Play Morning chat' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'More options' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
    expect(
      await screen.findByText('Why are you reporting this live?'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /spam/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
    await waitFor(() =>
      expect(reports.create).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: 'LIVE',
          targetId: 's1',
          reason: 'SPAM',
        }),
      ),
    );
    other.unmount();

    renderWithProviders(<ProfileLives host={HOST} profileId="p1" isMe />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Play Morning chat' }),
    );
    await screen.findByLabelText('Recording of the live');
    expect(
      screen.queryByRole('button', { name: 'More options' }),
    ).not.toBeInTheDocument();
  });

  it('says there are none yet', async () => {
    renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );
    expect(await screen.findByText('No lives yet')).toBeInTheDocument();
    expect(
      screen.queryByText('Lives you publish after they end appear here.'),
    ).not.toBeInTheDocument();
  });

  it('offers to try again when the lives cannot be loaded, instead of saying there are none', async () => {
    api.listPublished.mockRejectedValue(new Error('down'));
    renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );
    expect(
      await screen.findByRole('button', { name: /try again|retry/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText('No lives yet')).not.toBeInTheDocument();
  });

  it('announces that the lives are loading', async () => {
    api.listPublished.mockReturnValue(new Promise(() => {}));
    renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Loading...');
  });

  it('says there is no connection when opened offline, instead of saying there are none', async () => {
    onlineManager.setOnline(false);
    try {
      renderWithProviders(
        <ProfileLives host={HOST} profileId="p2" isMe={false} />,
      );
      expect(
        await screen.findByText('No internet connection'),
      ).toBeInTheDocument();
      expect(screen.queryByText('No lives yet')).not.toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('keeps the lives shown when the next page cannot be loaded', async () => {
    api.listPublished
      .mockResolvedValueOnce({ data: [recording()], nextCursor: 's1' })
      .mockRejectedValueOnce(new Error('down'));
    renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );
    await screen.findByRole('button', { name: 'Play Morning chat' });
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(api.listPublished).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Show more' }),
      ).not.toBeDisabled(),
    );
    expect(
      screen.getByRole('button', { name: 'Play Morning chat' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /try again|retry/i }),
    ).not.toBeInTheDocument();
  });

  it('loads the next page when asked', async () => {
    api.listPublished
      .mockResolvedValueOnce({
        data: [recording({ title: null })],
        nextCursor: 's1',
      })
      .mockResolvedValueOnce({
        data: [recording({ id: 's2', recordingDurationMs: 3_725_000 })],
        nextCursor: null,
      });
    renderWithProviders(
      <ProfileLives host={HOST} profileId="p2" isMe={false} />,
    );
    expect(
      await screen.findByRole('button', { name: 'Play Live' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('1:02:05')).toBeInTheDocument();
    expect(api.listPublished).toHaveBeenLastCalledWith('p2', 's1');
  });

  it('shows the owner their archive with the days left, and publishes from it', async () => {
    api.listMine.mockResolvedValue([
      recording({ id: 'k1', publishedAt: null, daysLeft: 1 }),
      recording({
        id: 'k2',
        title: 'Second',
        publishedAt: null,
        daysLeft: 12,
        recordingStatus: 'PROCESSING',
        thumbnailUrl: null,
      }),
    ]);
    renderWithProviders(<ProfileLives host={HOST} profileId="p1" isMe />);

    expect(await screen.findByText('Your archive')).toBeInTheDocument();
    expect(screen.getByText('1 day left')).toBeInTheDocument();
    expect(screen.getByText('12 days left')).toBeInTheDocument();
    expect(screen.getByText('Preparing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play Second' })).toBeDisabled();
    expect(
      screen.getByText('Lives you publish after they end appear here.'),
    ).toBeInTheDocument();

    // Only the ready one can be published or deleted.
    const publishButtons = screen.getAllByRole('button', { name: 'Publish' });
    expect(publishButtons).toHaveLength(1);
    fireEvent.click(publishButtons[0]);
    await waitFor(() => expect(api.publish).toHaveBeenCalledWith('k1'));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Published on your profile.'),
    );
  });

  it('deletes from the archive once confirmed, and says when it fails', async () => {
    api.listMine.mockResolvedValue([
      recording({ id: 'k1', publishedAt: null, daysLeft: 3 }),
    ]);
    renderWithProviders(<ProfileLives host={HOST} profileId="p1" isMe />);

    const confirm = async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Delete recording' }),
      );
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(
        Array.from(dialog.querySelectorAll('button')).find(
          (button) => button.textContent === 'Delete recording',
        ) as HTMLButtonElement,
      );
    };
    await confirm();
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('k1'));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Recording deleted.'),
    );

    api.remove.mockRejectedValue(new Error('down'));
    api.publish.mockRejectedValue(new Error('down'));
    await confirm();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The recording couldn’t be deleted. Try again.',
      ),
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The recording couldn’t be published. Try again.',
      ),
    );
  });
});
