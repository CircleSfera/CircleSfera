import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_GAP, NOTICE_ROOM, noticePlace } from './noticePlace';

const WIDTH = 390;
const HEIGHT = 844;

/** Elements with a box of their own, the last one on top, as on a screen. */
const boxes = new Map<Element, { top: number; height: number }>();

function put(
  html: string,
  top: number,
  height: number,
  into: Element = document.body,
) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const el = holder.firstElementChild as HTMLElement;
  into.append(el);
  boxes.set(el, { top, height });
  return el;
}

const place = () => noticePlace(16, WIDTH - 16);

describe('the place of a notice', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', WIDTH);
    vi.stubGlobal('innerHeight', HEIGHT);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const box = boxes.get(this) ?? { top: 0, height: 0 };
        return new DOMRect(0, box.top, WIDTH, box.height);
      },
    );
    document.elementsFromPoint = (_x, y) =>
      [...boxes]
        .filter(([, box]) => y >= box.top && y < box.top + box.height)
        .map(([el]) => el)
        .reverse();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boxes.clear();
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
    Reflect.deleteProperty(document, 'elementsFromPoint');
  });

  it('is at the bottom, where the styles say, with nothing there', () => {
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });

  it('is at the bottom in a browser that cannot tell what is there', () => {
    Reflect.deleteProperty(document, 'elementsFromPoint');
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });

  it('stands above a bar fixed at the bottom', () => {
    const bar = put('<nav style="position: fixed"></nav>', 780, 56);
    put('<button>Home</button>', 790, 40, bar);
    expect(place()).toEqual({
      edge: 'bottom',
      offset: HEIGHT - 780 + NOTICE_GAP,
    });
  });

  it('stands above every bar, one over the other', () => {
    const bar = put('<nav style="position: fixed"></nav>', 780, 56);
    put('<button>Home</button>', 790, 40, bar);
    const over = put('<div style="position: sticky"></div>', 700, 60);
    put('<input />', 706, 48, over);
    expect(place()).toEqual({
      edge: 'bottom',
      offset: HEIGHT - 700 + NOTICE_GAP,
    });
  });

  it('passes over the controls of a page, which move with it', () => {
    put('<button>Save</button>', 780, 48);
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });

  it('passes over a menu as tall as the page beside it', () => {
    const menu = put('<aside style="position: sticky"></aside>', 0, HEIGHT);
    put('<a href="/privacy">Privacy</a>', 780, 48, menu);
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });

  it('stands above the controls of a page that is locked, or marked still', () => {
    const field = put('<textarea></textarea>', 780, 48);
    const above = { edge: 'bottom', offset: HEIGHT - 780 + NOTICE_GAP };
    document.documentElement.style.overflow = 'hidden';
    expect(place()).toEqual(above);

    document.documentElement.removeAttribute('style');
    expect(place()).toEqual({ edge: 'bottom', offset: null });
    field.parentElement?.setAttribute('data-still-screen', '');
    expect(place()).toEqual(above);
    field.parentElement?.removeAttribute('data-still-screen');
  });

  it('passes over a list that scrolls in a locked page', () => {
    document.documentElement.style.overflow = 'hidden';
    const list = put('<div style="overflow-y: auto"></div>', 100, 740);
    vi.spyOn(list, 'scrollHeight', 'get').mockReturnValue(2000);
    vi.spyOn(list, 'clientHeight', 'get').mockReturnValue(740);
    put('<button>One of them</button>', 780, 48, list);
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });

  it('passes over what fills the screen, such as a video that pauses with a tap', () => {
    const screen = put('<div style="position: fixed"></div>', 0, HEIGHT);
    put('<button>Pause</button>', 0, HEIGHT, screen);
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });

  it('goes to the top when a dialog has its buttons at the bottom', () => {
    const dialog = put(
      '<div aria-modal="true" style="position: fixed"></div>',
      0,
      HEIGHT,
    );
    expect(place()).toEqual({ edge: 'bottom', offset: null });
    put('<button>Save</button>', 780, 48, dialog);
    expect(place()).toEqual({ edge: 'top', offset: null });
  });

  it('goes to the top when it would be too far up', () => {
    document.documentElement.style.overflow = 'hidden';
    for (let top = 300; top < HEIGHT; top += NOTICE_ROOM / 2) {
      put('<button>Row</button>', top, NOTICE_ROOM / 2);
    }
    expect(place()).toEqual({ edge: 'top', offset: null });
  });

  it('stands above the keyboard', () => {
    vi.stubGlobal('visualViewport', { offsetTop: 0, height: HEIGHT - 300 });
    expect(place()).toEqual({ edge: 'bottom', offset: 300 + NOTICE_GAP });
  });

  it('does not stand on another notice', () => {
    const toaster = put('<div class="app-toaster"></div>', 760, 60);
    toaster.style.position = 'fixed';
    put('<button>Close</button>', 770, 44, toaster);
    expect(place()).toEqual({ edge: 'bottom', offset: null });
  });
});
