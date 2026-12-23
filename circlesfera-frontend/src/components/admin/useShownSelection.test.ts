import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useShownSelection } from './useShownSelection';

describe('useShownSelection', () => {
  const show = (shown: string[]) =>
    renderHook(({ rows }) => useShownSelection(rows), {
      initialProps: { rows: shown },
    });

  it('drops a ticked row that leaves the list', () => {
    const { result, rerender } = show(['a', 'b', 'c']);
    act(() => result.current[1](new Set(['a', 'b'])));
    expect([...result.current[0]]).toEqual(['a', 'b']);

    rerender({ rows: ['b', 'c'] });

    expect([...result.current[0]]).toEqual(['b']);
  });

  it('has nothing ticked in an empty list', () => {
    const { result } = show([]);
    act(() => result.current[1](new Set(['a'])));
    expect(result.current[0].size).toBe(0);
  });
});
