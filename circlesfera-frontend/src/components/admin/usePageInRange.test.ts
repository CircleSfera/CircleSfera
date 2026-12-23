import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePageInRange } from './usePageInRange';

const pageAfter = (page: number, meta?: { totalPages: number }) => {
  const setPage = vi.fn();
  renderHook(() => usePageInRange(page, meta, setPage));
  return setPage.mock.calls;
};

describe('usePageInRange', () => {
  it('goes back to the last page that has something', () => {
    expect(pageAfter(3, { totalPages: 2 })).toEqual([[2]]);
  });

  it('goes back to the first page when nothing is left', () => {
    expect(pageAfter(2, { totalPages: 0 })).toEqual([[1]]);
  });

  it.each([
    ['a page that exists', 2, { totalPages: 2 }],
    ['an empty first page', 1, { totalPages: 0 }],
    ['a list still being read', 5, undefined],
  ])('leaves %s alone', (_what, page, meta) => {
    expect(pageAfter(page, meta)).toEqual([]);
  });

  it('is used by every staff list that has pages', () => {
    const code = import.meta.glob<string>(['./**/*.tsx', '!./**/*.test.tsx'], {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    const lists = Object.keys(code).filter((file) =>
      code[file].includes('<Pagination'),
    );
    expect(lists.length).toBeGreaterThan(20);
    expect(
      lists.filter(
        (file) =>
          !/usePageInRange\(\s*\w+,\s*\w*[fF]etching \? undefined :/.test(
            code[file],
          ),
      ),
    ).toEqual([]);
  });
});
