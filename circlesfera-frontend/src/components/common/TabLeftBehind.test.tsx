import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadAsNewProfile } from '../../hooks/useProfileSwitch';
import { realtimeService } from '../../services/realtime.service';
import { leaveSignedOut } from '../../stores/authStore';
import { useCallStore } from '../../stores/useCallStore';
import {
  type SessionElsewhere,
  useTabLeftBehind,
} from '../../utils/sharedSession';
import TabLeftBehind from './TabLeftBehind';

vi.mock('../../hooks/useProfileSwitch', () => ({
  reloadAsNewProfile: vi.fn(),
}));
vi.mock('../../services/realtime.service', () => ({
  realtimeService: { startOver: vi.fn() },
}));
vi.mock('../../stores/authStore', async (original) => ({
  ...(await original<typeof import('../../stores/authStore')>()),
  leaveSignedOut: vi.fn(),
}));

const set = (now: SessionElsewhere | null) =>
  act(() => useTabLeftBehind.setState({ now }));
const switched = { signedIn: true, username: 'luna', before: 'ana' };

describe('TabLeftBehind', () => {
  const queryClient = new QueryClient();
  const show = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <TabLeftBehind />
      </QueryClientProvider>,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    useTabLeftBehind.setState({ now: null });
    useCallStore.setState({ status: 'idle' });
  });

  it('covers the tab until it starts over, or the Profile is switched back', () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    show();
    expect(screen.queryByRole('dialog')).toBeNull();

    // The name comes a moment after the switch.
    set({ ...switched, username: null });
    expect(screen.getByRole('dialog')).toHaveTextContent('@ana');
    set(switched);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('@luna');
    expect(dialog).toHaveTextContent('@ana');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button'));
    expect(reloadAsNewProfile).toHaveBeenCalledOnce();
    expect(invalidate).not.toHaveBeenCalled();

    // What came meanwhile was of the other Profile: it is asked for again.
    set(null);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(invalidate).toHaveBeenCalledOnce();
    expect(realtimeService.startOver).toHaveBeenCalledOnce();
  });

  it('goes to sign in, and back to the page, when the session was closed', () => {
    show();
    set({ signedIn: false, username: null, before: 'ana' });
    fireEvent.click(screen.getByRole('button'));
    expect(leaveSignedOut).toHaveBeenCalledWith(
      undefined,
      expect.stringMatching(/^\/accounts\/login/),
    );
    expect(reloadAsNewProfile).not.toHaveBeenCalled();
  });

  it('stops what plays on the page and what starts to, but not a call', () => {
    const media = (inCall: boolean) => {
      const video = document.createElement('video');
      let paused = false;
      Object.defineProperty(video, 'paused', { get: () => paused });
      video.pause = vi.fn(() => {
        paused = true;
      });
      video.play = vi.fn(async () => {
        paused = false;
      });
      const place = document.createElement('div');
      if (inCall) place.dataset.callUi = '';
      place.append(video);
      document.body.append(place);
      return video;
    };
    const playing = media(false);
    const call = media(true);
    show();
    set(switched);
    expect(playing.pause).toHaveBeenCalledOnce();
    expect(call.pause).not.toHaveBeenCalled();

    const later = media(false);
    fireEvent.play(later);
    expect(later.pause).toHaveBeenCalledOnce();

    set(null);
    expect(playing.play).toHaveBeenCalledOnce();
    fireEvent.play(later);
    expect(later.pause).toHaveBeenCalledOnce();
    for (const one of [playing, call, later]) one.parentElement?.remove();
  });

  it('lets no key through to the page under it, but those of a call', () => {
    show();
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key });

    set(switched);
    for (const key of ['Backspace', '/', 'ArrowRight', 'Tab']) press(key);
    expect(heard).not.toHaveBeenCalled();
    expect(screen.getByRole('button')).toHaveFocus();

    // In a call the notice waits, and the keys go round the call only.
    const call = document.createElement('div');
    call.dataset.callUi = '';
    call.innerHTML = '<button>Mute</button><button>Hang up</button>';
    document.body.append(call);
    act(() => useCallStore.setState({ status: 'active' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(press('Enter')).toBe(false);
    for (const name of ['Mute', 'Hang up', 'Mute']) {
      press('Tab');
      expect(screen.getByRole('button', { name })).toHaveFocus();
    }
    expect(press('Enter')).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    call.remove();

    // The connection of a call that goes on is left alone.
    set(null);
    expect(realtimeService.startOver).not.toHaveBeenCalled();
    press('Backspace');
    expect(heard).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', heard);
  });
});
