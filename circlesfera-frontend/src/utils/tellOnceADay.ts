import type { RefObject } from 'react';

// Tells the server something of a promotion or an ad once a day, as it counts
// it. One that did not reach the server is told again the next time.
export function tellOnceADay(
  told: RefObject<string | null>,
  id: string,
  tell: (id: string) => Promise<unknown>,
) {
  const mark = `${id} ${new Date().toISOString().slice(0, 10)}`;
  if (told.current === mark) return;
  told.current = mark;
  tell(id).catch((error) => {
    if (told.current === mark) told.current = null;
    console.error(error);
  });
}
