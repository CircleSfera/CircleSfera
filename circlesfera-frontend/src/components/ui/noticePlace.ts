/** Where a short notice goes: which edge, and how far from it, in px. */
export interface NoticePlace {
  edge: 'top' | 'bottom';
  /** From the bottom of the window; null for the distance of the styles. */
  offset: number | null;
}

/** The room a notice of up to three lines takes. */
export const NOTICE_ROOM = 72;
/** As wide as a notice gets. */
const NOTICE_WIDTH = 420;
/** What is left between a notice and the bar it stands on. */
export const NOTICE_GAP = 12;
/** As far up as a notice goes to clear what is below, of the window. */
const HIGHEST = 0.4;

const CONTROLS =
  'button, a[href], input, textarea, select, [role="button"], [role="slider"]';

const scrolls = (el: Element) =>
  el.scrollHeight > el.clientHeight + 1 &&
  /auto|scroll/.test(getComputedStyle(el).overflowY);

/**
 * The top of what holds a control still on the screen (a bar, or the control
 * itself in a screen that does not scroll), or null for one that moves with
 * its page or its list: a notice may pass over that. A screen that does not
 * scroll is one whose page is locked, or marked `data-still-screen`.
 */
function pinnedTop(control: Element): number | null {
  const tall = window.innerHeight * HIGHEST;
  // What fills the screen (the backdrop of a dialog, a video that pauses with
  // a tap) is not something to keep clear of.
  if (control.getBoundingClientRect().height > tall) return null;
  for (let el: Element | null = control; el; el = el.parentElement) {
    if (el === document.body) break;
    if (scrolls(el)) return null;
    const { position } = getComputedStyle(el);
    if (position !== 'fixed' && position !== 'sticky') continue;
    const { top, height } = el.getBoundingClientRect();
    // A bar is cleared whole; of a full screen, only its control.
    if (height <= tall) return top;
    if (position === 'fixed') return control.getBoundingClientRect().top;
  }
  const still =
    getComputedStyle(document.documentElement).overflowY === 'hidden' ||
    control.closest('[data-still-screen]') !== null;
  return still ? control.getBoundingClientRect().top : null;
}

/** The highest still control under a notice standing at a height, or null. */
function blockedAt(left: number, right: number, bottom: number) {
  let highest: number | null = null;
  const width = Math.min(NOTICE_WIDTH, right - left);
  const start = (left + right - width) / 2;
  for (let row = 0; row <= 4; row++) {
    const y = bottom - (NOTICE_ROOM * row) / 4 - 1;
    // Closer together than a button is wide.
    for (let col = 0; col <= 14; col++) {
      const x = start + (width * col) / 14;
      const [under] = document
        .elementsFromPoint(x, y)
        .filter((el) => !el.closest('.app-toaster'));
      const control = under?.closest(CONTROLS);
      const top = control ? pinnedTop(control) : null;
      if (top !== null && (highest === null || top < highest)) highest = top;
    }
  }
  return highest;
}

/**
 * The place of a notice between two sides of the window: at the bottom, above
 * whatever stays there (a navigation bar, the field of a chat, the keyboard).
 * At the top when that would be too far up, or when an open dialog has its
 * buttons there.
 */
export function noticePlace(left: number, right: number): NoticePlace {
  const height = window.innerHeight;
  // Not every browser does: then the styles place it.
  if (!document.elementsFromPoint) return { edge: 'bottom', offset: null };
  const seen = window.visualViewport;
  const covered = seen
    ? Math.max(0, Math.round(height - seen.offsetTop - seen.height))
    : 0;
  const dialog = document.querySelector('[aria-modal="true"]') !== null;

  let offset = covered + NOTICE_GAP;
  let moved = covered > 0;
  while (offset <= covered + height * HIGHEST) {
    const top = blockedAt(left, right, height - offset);
    if (top === null) return { edge: 'bottom', offset: moved ? offset : null };
    if (dialog) break;
    // Always up, so it ends.
    offset = Math.max(offset + 1, Math.round(height - top) + NOTICE_GAP);
    moved = true;
  }
  return { edge: 'top', offset: null };
}
