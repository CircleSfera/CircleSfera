import { useEffect } from 'react';

// A queue loses the cases staff decide: when its last page is left with none,
// the list goes back to the last page that has some, instead of saying that
// nothing waits. `meta` is given once the page has been read again: what is
// kept from an earlier visit may count fewer pages than there are now.
export function usePageInRange(
  page: number,
  meta: { totalPages: number } | undefined,
  setPage: (page: number) => void,
): void {
  const last = meta && Math.max(1, meta.totalPages);
  useEffect(() => {
    if (last !== undefined && page > last) setPage(last);
  }, [page, last, setPage]);
}
