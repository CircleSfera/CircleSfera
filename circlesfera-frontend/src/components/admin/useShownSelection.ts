import { type Dispatch, type SetStateAction, useMemo, useState } from 'react';

// The rows staff have ticked in a list, for a decision on all of them at once.
// One that is no longer in the list, because it was decided on its own or the
// page moved, is not ticked any more: nothing is decided that is not seen.
export function useShownSelection(
  shown: string[],
): [Set<string>, Dispatch<SetStateAction<Set<string>>>] {
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const list = shown.join('\n');
  const selected = useMemo(
    () => new Set(list.split('\n').filter((key) => ticked.has(key))),
    [list, ticked],
  );
  return [selected, setTicked];
}
