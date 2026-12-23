import type { PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

/** How long a finger rests on a story before it stops it, in ms. */
const HOLD_MS = 200;
/** How far a finger may move and still be a tap, in px. */
const TAP_PX = 10;

/**
 * A finger, or the mouse, held down on a story: the story stops while it is
 * held, and goes on whatever ends it. The end is heard from the whole window:
 * a finger the browser takes for itself, a second finger or the app going to
 * the back are not told to what was pressed.
 */
export function useStoryPress(onTap: (side: 'left' | 'right') => void) {
  const [isHeld, setIsHeld] = useState(false);
  const end = useRef<(() => void) | null>(null);
  const secondFinger = useRef<number | null>(null);
  const tap = useRef(onTap);
  useEffect(() => {
    tap.current = onTap;
  });
  useEffect(() => () => end.current?.(), []);

  const press = (event: ReactPointerEvent, atOnce: boolean) => {
    const { pointerId, clientX, clientY } = event;
    // A second finger ends the press of the first, and starts none.
    const isSecond = secondFinger.current === pointerId;
    secondFinger.current = null;
    if (isSecond || end.current || event.button > 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    let held = false;
    const hold = () => {
      held = true;
      setIsHeld(true);
    };
    const timer = setTimeout(hold, HOLD_MS);
    if (atOnce) hold();

    const listening = new AbortController();
    const options = { capture: true, signal: listening.signal };
    const finish = () => {
      clearTimeout(timer);
      listening.abort();
      end.current = null;
      setIsHeld(false);
    };
    end.current = finish;

    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      finish();
      const moved = Math.hypot(up.clientX - clientX, up.clientY - clientY);
      if (held || moved >= TAP_PX) return;
      tap.current(up.clientX - box.left < box.width * 0.3 ? 'left' : 'right');
    };
    const onDown = (down: PointerEvent) => {
      if (down.pointerId === pointerId) return;
      // Heard here before what it came down on hears it.
      secondFinger.current = down.pointerId;
      finish();
    };
    const onMove = (move: PointerEvent) => {
      // The mouse was let go outside the page, which was told nothing.
      if (move.pointerType === 'mouse' && move.buttons === 0) finish();
    };
    window.addEventListener('pointerup', onUp, options);
    window.addEventListener('pointerdown', onDown, options);
    window.addEventListener('pointermove', onMove, options);
    window.addEventListener('pointercancel', finish, options);
    window.addEventListener('lostpointercapture', finish, options);
    // Of the window itself: capturing would hear a field losing the focus.
    window.addEventListener('blur', finish, { signal: listening.signal });
    document.addEventListener('visibilitychange', finish, options);
  };

  return {
    isHeld,
    /** On the story: it stops a moment later, unless it was a tap. */
    onStory: (event: ReactPointerEvent) => press(event, false),
    /** On something to answer or open: the story stops at once. */
    onSticker: (event: ReactPointerEvent) => press(event, true),
  };
}
