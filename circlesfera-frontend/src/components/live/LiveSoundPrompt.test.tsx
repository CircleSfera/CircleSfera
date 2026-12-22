import { RoomContext } from '@livekit/components-react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Room, RoomEvent } from 'livekit-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import LiveSoundPrompt from './LiveSoundPrompt';

// The video room's own library, not a copy of it: what it tells when the
// browser keeps the sound off, and what it takes to turn it on.

let room: Room;

/** The browser refuses to play sound, or takes it, as the room tells it. */
const tell = (canPlay: boolean) =>
  act(() => {
    vi.spyOn(room, 'canPlaybackAudio', 'get').mockReturnValue(canPlay);
    room.emit(RoomEvent.AudioPlaybackStatusChanged, canPlay);
  });

function open(lng: 'en' | 'es' = 'en') {
  return renderWithProviders(
    <RoomContext.Provider value={room}>
      <p>the video</p>
      <LiveSoundPrompt />
    </RoomContext.Provider>,
    { lng },
  );
}

const prompt = () =>
  screen.queryByRole('button', { name: 'Tap to turn on the sound' });

describe('LiveSoundPrompt', () => {
  beforeEach(() => {
    room = new Room();
    vi.spyOn(room, 'startAudio').mockImplementation(async () => {
      vi.spyOn(room, 'canPlaybackAudio', 'get').mockReturnValue(true);
      room.emit(RoomEvent.AudioPlaybackStatusChanged, true);
    });
  });

  it('draws nothing, and asks for nothing, while there is sound', () => {
    open();

    expect(prompt()).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('the video'));
    expect(room.startAudio).not.toHaveBeenCalled();
  });

  it('shows when the browser keeps the sound off, and one press turns it on', async () => {
    open();
    tell(false);

    const button = prompt() as HTMLElement;
    expect(button).toBeInTheDocument();
    fireEvent.click(button);

    expect(room.startAudio).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(prompt()).not.toBeInTheDocument());

    // With the sound on, a tap is only a tap.
    fireEvent.click(screen.getByText('the video'));
    expect(room.startAudio).toHaveBeenCalledTimes(1);
  });

  it('turns the sound on with a tap anywhere on the video', async () => {
    open();
    tell(false);

    fireEvent.touchEnd(screen.getByText('the video'));

    expect(room.startAudio).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(prompt()).not.toBeInTheDocument());
  });

  it('stays when the browser still refuses', async () => {
    vi.mocked(room.startAudio).mockRejectedValue(new Error('NotAllowedError'));
    open();
    tell(false);

    await act(async () => {
      fireEvent.click(prompt() as HTMLElement);
    });

    expect(prompt()).toBeInTheDocument();
  });

  it('says it in Spanish too', () => {
    open('es');
    tell(false);

    expect(
      screen.getByRole('button', { name: 'Tocar para activar el sonido' }),
    ).toBeInTheDocument();
  });
});
