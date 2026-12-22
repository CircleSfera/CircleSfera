import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
  probeVideoDuration,
} from '../../../constants/uploadLimits';
import { renderWithProviders } from '../../../test/test-utils';
import StoryCapture, { type StoryCaptureProps } from './StoryCapture';

vi.mock('../../../constants/uploadLimits', async (original) => ({
  ...(await original<typeof import('../../../constants/uploadLimits')>()),
  probeVideoDuration: vi.fn(),
}));

/** A camera track, with a light when asked for. */
function cameraTrack(torch = false) {
  return {
    kind: 'video',
    stop: vi.fn(),
    getCapabilities: () => ({ torch }),
    applyConstraints: vi.fn().mockResolvedValue(undefined),
  };
}

function stream(tracks: ReturnType<typeof cameraTrack>[]) {
  return {
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
  };
}

const getUserMedia = vi.fn();
const recorders: FakeRecorder[] = [];

class FakeRecorder {
  static isTypeSupported = (type: string) => type === 'video/webm';
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  stream: unknown;
  options: { mimeType: string };
  constructor(stream: unknown, options: { mimeType: string }) {
    this.stream = stream;
    this.options = options;
    recorders.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({
      data: new Blob(['video'], { type: 'video/webm' }),
    });
    this.onstop?.();
  }
}

function show(extra: Partial<StoryCaptureProps> = {}) {
  const props = {
    onCapture: vi.fn(),
    onOpenGallery: vi.fn(),
    onCreate: vi.fn(),
    onClose: vi.fn(),
  };
  renderWithProviders(<StoryCapture {...props} {...extra} />, { lng: 'es' });
  return props;
}

const shutter = () =>
  screen.getByRole('button', {
    name: 'Hacer una foto, o mantener para grabar un vídeo',
  });

describe('StoryCapture', () => {
  beforeEach(() => {
    recorders.length = 0;
    getUserMedia.mockReset();
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal(
      'MediaStream',
      class {
        tracks: unknown[];
        constructor(tracks: unknown[]) {
          this.tracks = tracks;
        }
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows the back camera with its controls once it is on, and asks for no microphone', async () => {
    getUserMedia.mockResolvedValue(stream([cameraTrack()]));
    show();

    await waitFor(() => expect(shutter()).toBeInTheDocument());
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0][0]).toMatchObject({
      video: { facingMode: 'environment' },
      audio: false,
    });
    for (const name of [
      'Cerrar la cámara',
      'Elegir de la galería',
      'Cambiar de cámara',
      'Crear Historia de Texto',
    ]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    // No light on this camera: no button for it.
    expect(
      screen.queryByRole('button', { name: 'Encender la luz' }),
    ).not.toBeInTheDocument();
  });

  it('switches to the front camera, and stops the one it leaves', async () => {
    const back = cameraTrack();
    getUserMedia
      .mockResolvedValueOnce(stream([back]))
      .mockResolvedValueOnce(stream([cameraTrack()]));
    show();
    await waitFor(() => expect(shutter()).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar de cámara' }));

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect(getUserMedia.mock.calls[1][0].video.facingMode).toBe('user');
    expect(back.stop).toHaveBeenCalled();
  });

  it('switches the light on and off where the camera has one', async () => {
    const track = cameraTrack(true);
    getUserMedia.mockResolvedValue(stream([track]));
    show();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Encender la luz' }),
    );

    await waitFor(() =>
      expect(track.applyConstraints).toHaveBeenCalledWith({
        advanced: [{ torch: true }],
      }),
    );
    expect(
      await screen.findByRole('button', { name: 'Apagar la luz' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('records while the shutter is held, asking for the microphone then, and hands the video over', async () => {
    const sound = { ...cameraTrack(), kind: 'audio' };
    getUserMedia
      .mockResolvedValueOnce(stream([cameraTrack()]))
      .mockResolvedValueOnce(stream([sound]));
    const { onCapture } = show();
    await waitFor(() => expect(shutter()).toBeInTheDocument());
    vi.useFakeTimers();

    fireEvent.pointerDown(shutter(), { pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    await act(async () => {});
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true });
    expect(recorders).toHaveLength(1);
    expect(recorders[0].options.mimeType).toBe('video/webm');
    expect(screen.getByTestId('story-capture-progress')).toBeInTheDocument();

    fireEvent.pointerUp(screen.getByRole('button', { name: 'Grabando' }));

    const [[file]] = onCapture.mock.calls;
    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe('video/webm');
    expect(sound.stop).toHaveBeenCalled();
  });

  const hide = () => {
    Object.defineProperty(document, 'hidden', {
      value: true,
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
  };

  it('drops a video being recorded, and the microphone, when the screen is hidden', async () => {
    const sound = { ...cameraTrack(), kind: 'audio' };
    getUserMedia
      .mockResolvedValueOnce(stream([cameraTrack()]))
      .mockResolvedValueOnce(stream([sound]));
    const { onCapture } = show();
    await waitFor(() => expect(shutter()).toBeInTheDocument());
    vi.useFakeTimers();
    fireEvent.pointerDown(shutter(), { pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    await act(async () => {});
    expect(recorders[0].state).toBe('recording');

    hide();

    expect(recorders[0].state).toBe('inactive');
    expect(sound.stop).toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('records nothing when the screen is hidden while the microphone is asked for', async () => {
    const sound = { ...cameraTrack(), kind: 'audio' };
    let answer: (s: unknown) => void = () => {};
    getUserMedia
      .mockResolvedValueOnce(stream([cameraTrack()]))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      )
      .mockResolvedValue(stream([cameraTrack()]));
    const { onCapture } = show();
    await waitFor(() => expect(shutter()).toBeInTheDocument());
    vi.useFakeTimers();
    fireEvent.pointerDown(shutter(), { pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });

    hide();
    await act(async () => {
      answer(stream([sound]));
    });

    expect(recorders).toHaveLength(0);
    expect(sound.stop).toHaveBeenCalled();
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('stops a video at the longest a story takes', async () => {
    getUserMedia
      .mockResolvedValueOnce(stream([cameraTrack()]))
      .mockRejectedValueOnce(new Error('no microphone'));
    const { onCapture } = show();
    await waitFor(() => expect(shutter()).toBeInTheDocument());
    vi.useFakeTimers();

    fireEvent.pointerDown(shutter(), { pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    await act(async () => {});
    expect(recorders).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });

    expect(onCapture).toHaveBeenCalledTimes(1);
  });

  it('offers the gallery and a text story when the camera is refused', async () => {
    getUserMedia.mockRejectedValue(
      Object.assign(new Error('no'), { name: 'NotAllowedError' }),
    );
    const props = show();

    expect(
      await screen.findByText(/La cámara no está permitida/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Hacer una foto/ })).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Elegir de la galería' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Crear Historia de Texto' }),
    );
    expect(props.onOpenGallery).toHaveBeenCalled();
    expect(props.onCreate).toHaveBeenCalled();
  });

  it('says there is no camera when the device has none', async () => {
    getUserMedia.mockRejectedValue(
      Object.assign(new Error('none'), { name: 'NotFoundError' }),
    );
    show();

    expect(
      await screen.findByText('Aquí no hay una cámara que usar.'),
    ).toBeInTheDocument();
  });

  it('stops the camera while the page is hidden, and starts it again after', async () => {
    const track = cameraTrack();
    getUserMedia.mockResolvedValue(stream([track]));
    show();
    await waitFor(() => expect(shutter()).toBeInTheDocument());

    Object.defineProperty(document, 'hidden', {
      value: true,
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(track.stop).toHaveBeenCalled();

    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  });

  describe('one camera for every format', () => {
    const frameShutter = () =>
      screen.getByRole('button', {
        name: 'Grabar o parar, o mantener para grabar',
      });

    it('shows the formats along the bottom and changes to the one tapped', async () => {
      getUserMedia.mockResolvedValue(stream([cameraTrack()]));
      const onModeChange = vi.fn();
      show({ mode: 'POST', onModeChange });
      await waitFor(() => expect(shutter()).toBeInTheDocument());

      const formats = screen.getByRole('group', { name: 'Qué crear' });
      const names = Array.from(formats.querySelectorAll('button')).map(
        (b) => b.textContent,
      );
      expect(names).toEqual(['Publicación', 'Historia', 'Frame', 'En directo']);
      expect(
        screen.getByRole('button', { name: 'Publicación' }),
      ).toHaveAttribute('aria-pressed', 'true');
      // A text story belongs to stories only.
      expect(
        screen.queryByRole('button', { name: 'Crear Historia de Texto' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Frame' }));
      expect(onModeChange).toHaveBeenCalledWith('FRAME');
    });

    it('a Frame records with a tap and stops with the next', async () => {
      getUserMedia
        .mockResolvedValueOnce(stream([cameraTrack()]))
        .mockResolvedValueOnce(stream([]));
      const { onCapture } = show({ mode: 'FRAME', onModeChange: vi.fn() });
      await waitFor(() => expect(frameShutter()).toBeInTheDocument());

      fireEvent.pointerDown(frameShutter(), { pointerId: 1 });
      fireEvent.pointerUp(frameShutter(), { pointerId: 1 });
      await waitFor(() => expect(recorders).toHaveLength(1));
      expect(onCapture).not.toHaveBeenCalled();

      const recording = await screen.findByRole('button', { name: 'Grabando' });
      fireEvent.pointerDown(recording, { pointerId: 2 });
      fireEvent.pointerUp(recording, { pointerId: 2 });

      const [[file]] = onCapture.mock.calls;
      expect(file.type).toBe('video/webm');
    });

    it('a Frame stops by itself at its longest length', async () => {
      getUserMedia
        .mockResolvedValueOnce(stream([cameraTrack()]))
        .mockResolvedValueOnce(stream([]));
      const { onCapture } = show({ mode: 'FRAME', onModeChange: vi.fn() });
      await waitFor(() => expect(frameShutter()).toBeInTheDocument());
      vi.useFakeTimers();

      fireEvent.keyDown(frameShutter(), { key: 'Enter' });
      await act(async () => {});
      expect(recorders).toHaveLength(1);

      await act(async () => {
        vi.advanceTimersByTime(FRAME_MAX_DURATION_SEC * 1000 - 1);
      });
      expect(onCapture).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(onCapture).toHaveBeenCalledTimes(1);
    });

    it('live shows the camera and goes on to start the live, with no gallery or shutter', async () => {
      getUserMedia.mockResolvedValue(stream([cameraTrack()]));
      const onGoLive = vi.fn();
      show({ mode: 'LIVE', onModeChange: vi.fn(), onGoLive });

      fireEvent.click(
        await screen.findByRole('button', { name: 'Ir al directo' }),
      );

      expect(onGoLive).toHaveBeenCalledTimes(1);
      expect(
        screen.queryByRole('button', { name: 'Elegir de la galería' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /Hacer una foto/ }),
      ).not.toBeInTheDocument();
    });

    it.each([
      ['POST', 1],
      ['FRAME', 1],
      ['STORY', 0],
    ] as const)(
      'with no camera at all, a %s goes to the gallery by itself',
      async (mode, times) => {
        getUserMedia.mockRejectedValue({ name: 'NotFoundError' });
        const onNoCamera = vi.fn();
        show({ mode, onModeChange: vi.fn(), onNoCamera });

        await screen.findByText('Aquí no hay una cámara que usar.');
        // The gallery opens from an effect, run once the message is drawn.
        await waitFor(() => expect(onNoCamera).toHaveBeenCalledTimes(times));
      },
    );

    it('a refused camera stays on its message, for every format', async () => {
      getUserMedia.mockRejectedValue({ name: 'NotAllowedError' });
      const onNoCamera = vi.fn();
      show({ mode: 'POST', onModeChange: vi.fn(), onNoCamera });

      await screen.findByText(/La cámara no está permitida/);
      expect(onNoCamera).not.toHaveBeenCalled();
      expect(
        screen.getByRole('button', { name: 'Elegir de la galería' }),
      ).toBeInTheDocument();
    });
  });

  describe('a Frame recorded in clips', () => {
    const shutter = () =>
      screen.getByRole('button', {
        name: 'Grabar o parar, o mantener para grabar',
      });

    /** Records one clip of the given length with a tap, and another tap. */
    async function recordClip(ms: number) {
      fireEvent.keyDown(shutter(), { key: 'Enter' });
      await act(async () => {});
      await act(async () => {
        vi.advanceTimersByTime(ms);
      });
      fireEvent.keyDown(screen.getByRole('button', { name: 'Grabando' }), {
        key: 'Enter',
      });
      await act(async () => {});
    }

    it('adds each recording as a clip, goes on once they make a Frame, and takes the last one back', async () => {
      getUserMedia.mockResolvedValue(stream([cameraTrack()]));
      const onCaptureClips = vi.fn();
      const onCapture = vi.fn();
      renderWithProviders(
        <StoryCapture
          mode="FRAME"
          onModeChange={vi.fn()}
          onCaptureClips={onCaptureClips}
          onCapture={onCapture}
          onOpenGallery={vi.fn()}
          onCreate={vi.fn()}
          onClose={vi.fn()}
        />,
        { lng: 'es' },
      );
      await waitFor(() => expect(shutter()).toBeInTheDocument());
      vi.useFakeTimers();

      const short = (FRAME_MIN_DURATION_SEC * 1000) / 2;
      vi.mocked(probeVideoDuration).mockResolvedValue(short / 1000);
      await recordClip(short);
      const next = screen.getByRole('button', { name: 'Seguir con los clips' });
      expect(next).toBeDisabled();
      expect(screen.getByText(/al menos/)).toBeInTheDocument();
      // Changing format would lose the clips.
      expect(screen.getByRole('button', { name: 'Historia' })).toBeDisabled();

      await recordClip(short);
      expect(next).toBeEnabled();
      fireEvent.click(next);
      const [[clips]] = onCaptureClips.mock.calls;
      expect(clips).toHaveLength(2);
      expect(clips.every((c: { file: File }) => c.file instanceof File)).toBe(
        true,
      );
      expect(onCapture).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole('button', { name: 'Borrar el último clip' }),
      );
      expect(next).toBeDisabled();
    });

    /** The Frame's camera, with two recordings of half the shortest Frame. */
    async function twoHalves() {
      getUserMedia.mockResolvedValue(stream([cameraTrack()]));
      const onCaptureClips = vi.fn();
      renderWithProviders(
        <StoryCapture
          mode="FRAME"
          onModeChange={vi.fn()}
          onCaptureClips={onCaptureClips}
          onCapture={vi.fn()}
          onOpenGallery={vi.fn()}
          onCreate={vi.fn()}
          onClose={vi.fn()}
        />,
        { lng: 'es' },
      );
      await waitFor(() => expect(shutter()).toBeInTheDocument());
      vi.useFakeTimers();
      await recordClip((FRAME_MIN_DURATION_SEC * 1000) / 2);
      await recordClip((FRAME_MIN_DURATION_SEC * 1000) / 2);
      return {
        onCaptureClips,
        next: () =>
          screen.getByRole('button', { name: 'Seguir con los clips' }),
      };
    }

    it('says while it is recording, and while it holds clips', async () => {
      getUserMedia.mockResolvedValue(stream([cameraTrack()]));
      vi.mocked(probeVideoDuration).mockResolvedValue(3);
      const onHoldingChange = vi.fn();
      const { unmount } = renderWithProviders(
        <StoryCapture
          mode="FRAME"
          onCaptureClips={vi.fn()}
          onHoldingChange={onHoldingChange}
          onCapture={vi.fn()}
          onOpenGallery={vi.fn()}
          onCreate={vi.fn()}
          onClose={vi.fn()}
        />,
        { lng: 'es' },
      );
      await waitFor(() => expect(shutter()).toBeInTheDocument());
      vi.useFakeTimers();
      expect(onHoldingChange).not.toHaveBeenCalled();

      fireEvent.keyDown(shutter(), { key: 'Enter' });
      await act(async () => {});
      expect(onHoldingChange).toHaveBeenLastCalledWith(true);
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      fireEvent.keyDown(screen.getByRole('button', { name: 'Grabando' }), {
        key: 'Enter',
      });
      await act(async () => {});
      expect(onHoldingChange).toHaveBeenLastCalledWith(true);

      fireEvent.click(
        screen.getByRole('button', { name: 'Borrar el último clip' }),
      );
      expect(onHoldingChange).toHaveBeenLastCalledWith(false);

      await recordClip(3000);
      expect(onHoldingChange).toHaveBeenLastCalledWith(true);
      unmount();
      expect(onHoldingChange).toHaveBeenLastCalledWith(false);
    });

    it('counts what each file lasts, not what the clock said', async () => {
      // The clock says the shortest Frame; the files last a little less.
      const half = FRAME_MIN_DURATION_SEC / 2;
      vi.mocked(probeVideoDuration).mockResolvedValue(half - 0.0204);
      const { next } = await twoHalves();
      expect(next()).toBeDisabled();
      expect(screen.getByText(/al menos/)).toBeInTheDocument();
    });

    it('hands over the length of the files, in whole milliseconds', async () => {
      vi.mocked(probeVideoDuration).mockResolvedValue(9.0129);
      const { next, onCaptureClips } = await twoHalves();
      fireEvent.click(next());
      expect(
        onCaptureClips.mock.calls[0][0].map((c: { ms: number }) => c.ms),
      ).toEqual([9012, 9012]);
    });

    it('does not go on until the files are measured, and by the clock when one cannot be', async () => {
      let fail = () => {};
      vi.mocked(probeVideoDuration)
        .mockResolvedValueOnce(9)
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              fail = () => reject(new Error('probe_failed'));
            }),
        );
      const { next, onCaptureClips } = await twoHalves();
      expect(next()).toBeDisabled();

      await act(async () => fail());
      fireEvent.click(next());
      expect(
        onCaptureClips.mock.calls[0][0].map((c: { ms: number }) => c.ms),
      ).toEqual([9000, (FRAME_MIN_DURATION_SEC * 1000) / 2]);
    });
  });
});
