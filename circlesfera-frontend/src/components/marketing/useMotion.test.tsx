import { act, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMotionPause } from './MotionToggle';
import { useMotion, useScene } from './useMotion';

const scene = vi.hoisted(() => ({
  play: vi.fn(),
  pause: vi.fn(),
}));
const gsap = vi.hoisted(() => ({
  registerPlugin: vi.fn(),
  revert: vi.fn(),
  timeline: vi.fn(),
  context: vi.fn(),
}));
vi.mock('gsap', () => ({ gsap }));
vi.mock('gsap/ScrollTrigger', () => ({ ScrollTrigger: {} }));

const steps = vi.fn();
function Scene({ playing }: { playing: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, steps);
  return <div ref={root}>A drawn screen</div>;
}

function Moved() {
  const root = useRef<HTMLDivElement>(null);
  useMotion(root, steps);
  return <div ref={root}>A drawn part</div>;
}

function askForLessMotion(less: boolean) {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: less,
  } as MediaQueryList);
}

describe('useScene', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gsap.timeline.mockReturnValue(scene);
    gsap.context.mockImplementation((build: () => void) => {
      build();
      return { revert: gsap.revert };
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('leaves everything as it is drawn when less motion is asked for', async () => {
    askForLessMotion(true);
    render(<Scene playing />);
    await new Promise((done) => setTimeout(done, 20));

    expect(screen.getByText('A drawn screen')).toBeInTheDocument();
    expect(gsap.context).not.toHaveBeenCalled();
    expect(steps).not.toHaveBeenCalled();
  });

  it('stops when the animations are paused, and goes on after', async () => {
    askForLessMotion(false);
    render(<Scene playing />);
    await waitFor(() => expect(scene.play).toHaveBeenCalledOnce());

    act(() => useMotionPause.getState().toggle());
    expect(scene.pause).toHaveBeenCalled();
    act(() => useMotionPause.getState().toggle());
    expect(scene.play).toHaveBeenCalledTimes(2);
  });

  it('moves nothing else until someone moves in the page', async () => {
    askForLessMotion(false);
    render(<Moved />);
    await new Promise((done) => setTimeout(done, 20));
    expect(steps).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(steps).toHaveBeenCalledOnce());
  });

  it('prepares nothing until it is looked at', async () => {
    askForLessMotion(false);
    const { rerender } = render(<Scene playing={false} />);
    await new Promise((done) => setTimeout(done, 20));
    expect(steps).not.toHaveBeenCalled();

    rerender(<Scene playing />);
    await waitFor(() => expect(scene.play).toHaveBeenCalledOnce());
    expect(steps).toHaveBeenCalledOnce();
  });

  it('waits while nobody looks at it, goes on after, and puts things back when it goes', async () => {
    askForLessMotion(false);
    const { rerender, unmount } = render(<Scene playing />);
    await waitFor(() => expect(scene.play).toHaveBeenCalledOnce());

    rerender(<Scene playing={false} />);
    expect(scene.pause).toHaveBeenCalled();
    rerender(<Scene playing />);
    expect(scene.play).toHaveBeenCalledTimes(2);
    expect(steps).toHaveBeenCalledOnce();

    unmount();
    expect(gsap.revert).toHaveBeenCalled();
  });
});
