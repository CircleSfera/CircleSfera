import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStoryPress } from './useStoryPress';

const onTap = vi.fn();

function Screen() {
  const press = useStoryPress(onTap);
  return (
    <>
      <div data-testid="story" onPointerDown={press.onStory} />
      <button type="button" onPointerDown={press.onSticker}>
        sticker
      </button>
      <output>{press.isHeld ? 'stopped' : 'going'}</output>
    </>
  );
}

const state = () => screen.getByRole('status').textContent;
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const finger = { pointerId: 1, clientX: 200, clientY: 300 };

describe('useStoryPress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    render(<Screen />);
    screen.getByTestId('story').getBoundingClientRect = () =>
      ({ left: 0, width: 300 }) as DOMRect;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const down = () => fireEvent.pointerDown(screen.getByTestId('story'), finger);
  const hold = () => {
    down();
    wait(300);
    expect(state()).toBe('stopped');
  };

  it.each<[string, () => void]>([
    ['it is let go, wherever the finger is', () => up(document.body)],
    [
      'the browser takes it for itself',
      () => void fireEvent.pointerCancel(document.body, finger),
    ],
    [
      'the pointer is lost',
      () => void fireEvent.lostPointerCapture(document.body, finger),
    ],
    [
      'a second finger comes down',
      () =>
        void fireEvent.pointerDown(screen.getByTestId('story'), {
          ...finger,
          pointerId: 2,
        }),
    ],
    ['the window loses the focus', () => void fireEvent.blur(window)],
    [
      'the app goes to the back',
      () => void fireEvent(document, new Event('visibilitychange')),
    ],
    [
      'the mouse was let go outside the page',
      () =>
        void fireEvent.pointerMove(document.body, {
          ...finger,
          pointerType: 'mouse',
          buttons: 0,
        }),
    ],
  ])('lets the story go on when %s', (_what, end) => {
    hold();
    end();
    expect(state()).toBe('going');
    // The rest of that press says nothing more.
    up(document.body);
    wait(1000);
    expect(state()).toBe('going');
    expect(onTap).not.toHaveBeenCalled();
  });

  function up(target: Element, over = {}) {
    fireEvent.pointerUp(target, { ...finger, ...over });
  }

  it('is a tap when it is short and does not move, on either side', () => {
    down();
    up(document.body);
    expect(onTap).toHaveBeenLastCalledWith('right');

    fireEvent.pointerDown(screen.getByTestId('story'), {
      ...finger,
      clientX: 20,
    });
    up(document.body, { clientX: 20 });
    expect(onTap).toHaveBeenLastCalledWith('left');
    expect(state()).toBe('going');
  });

  it('is no tap once it moved, or once it was taken away', () => {
    down();
    up(document.body, { clientX: 120 });
    down();
    fireEvent.pointerCancel(document.body, finger);
    up(document.body);
    expect(onTap).not.toHaveBeenCalled();
  });

  it('is not ended by a field losing the focus', () => {
    hold();
    fireEvent.blur(screen.getByRole('button'));
    expect(state()).toBe('stopped');
  });

  it('stops the story at once on a sticker, and is no tap of the story', () => {
    fireEvent.pointerDown(screen.getByRole('button'), finger);
    expect(state()).toBe('stopped');
    up(screen.getByRole('button'));
    expect(state()).toBe('going');
    expect(onTap).not.toHaveBeenCalled();
  });
});
