import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signInAgain } from '../services/api';
import { keepSessionFresh } from '../services/sessionKeepAlive';
import { useSessionKeepAlive } from './useSessionKeepAlive';

vi.mock('../services/api', () => ({ signInAgain: vi.fn() }));
vi.mock('../services/sessionKeepAlive', () => ({ keepSessionFresh: vi.fn() }));

describe('useSessionKeepAlive', () => {
  const stop = vi.fn();

  beforeEach(() => {
    vi.mocked(keepSessionFresh).mockReset().mockReturnValue(stop);
    stop.mockReset();
  });

  it('keeps nothing fresh while signed out', () => {
    renderHook(() => useSessionKeepAlive(false));

    expect(keepSessionFresh).not.toHaveBeenCalled();
  });

  it("keeps the participant's session fresh while signed in, and stops on sign-out", () => {
    const { rerender } = renderHook(
      ({ active }) => useSessionKeepAlive(active),
      { initialProps: { active: true } },
    );

    // A session that cannot be renewed sends to sign in again, back here.
    expect(keepSessionFresh).toHaveBeenCalledWith('/auth/refresh', signInAgain);
    expect(stop).not.toHaveBeenCalled();

    rerender({ active: false });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
