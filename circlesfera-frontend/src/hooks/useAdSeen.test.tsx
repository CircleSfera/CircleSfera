import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdSeen } from './useAdSeen';

describe('useAdSeen', () => {
  let onScreen: (ratio: number) => void;
  const seen = vi.fn();
  const disconnect = vi.fn();
  let visibility: DocumentVisibilityState;

  const show = (first: string | undefined) => {
    const element = { current: document.createElement('div') };
    return renderHook(({ adId }) => useAdSeen(element, adId, seen), {
      initialProps: { adId: first },
    });
  };
  const pageIs = (state: DocumentVisibilityState) => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    seen.mockClear();
    disconnect.mockClear();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visibility,
    );
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = vi.fn();
        disconnect = disconnect;
        constructor(callback: IntersectionObserverCallback) {
          onScreen = (intersectionRatio) =>
            callback(
              [{ intersectionRatio } as IntersectionObserverEntry],
              {} as IntersectionObserver,
            );
        }
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('counts half of it on screen for a whole second', () => {
    show('ad-1');
    onScreen(0.5);
    wait(999);
    expect(seen).not.toHaveBeenCalled();
    wait(1);
    expect(seen.mock.calls).toEqual([['ad-1']]);
  });

  it('counts nothing of less than half, nor of two short looks', () => {
    show('ad-1');
    onScreen(0.4);
    wait(5000);
    for (let i = 0; i < 2; i++) {
      onScreen(0.8);
      wait(600);
      onScreen(0.1);
      wait(600);
    }
    expect(seen).not.toHaveBeenCalled();
  });

  it('waits while the page is not in front', () => {
    show('ad-1');
    pageIs('hidden');
    onScreen(1);
    wait(5000);
    expect(seen).not.toHaveBeenCalled();
    pageIs('visible');
    wait(1000);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('counts anew another ad in its place, and nothing once it is gone', () => {
    const { rerender, unmount } = show('ad-1');
    onScreen(1);
    wait(500);
    rerender({ adId: 'ad-2' });
    onScreen(1);
    wait(1000);
    expect(seen.mock.calls).toEqual([['ad-2']]);
    rerender({ adId: 'ad-3' });
    onScreen(1);
    unmount();
    wait(5000);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(3);
  });

  it('watches nothing when there is no ad', () => {
    const watch = vi.fn();
    vi.stubGlobal('IntersectionObserver', watch);
    show(undefined);
    expect(watch).not.toHaveBeenCalled();
  });
});
