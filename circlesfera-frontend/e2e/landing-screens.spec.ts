import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  type Browser,
  expect,
  type Page,
  test,
  webkit,
} from '@playwright/test';
import { showScene } from './helpers/live';
import {
  prepareAuthenticatedSession,
  prepareGuestSession,
  testPost,
  testProfile,
} from './helpers/session';

/**
 * The phones of the public pages show the app as it is. Each screen of the
 * app is opened with the same example content, and every word, icon and
 * picture on it has to be in the drawing: in the same place, of the same size
 * and colour. A change to a screen of the app fails here until its drawing
 * changes too.
 */

// The photographs of the example content, and how each begins: what tells one
// from another once it is written into the page.
const PHOTOS_DIR = path.join('src', 'assets', 'marketing', 'photos');
const PHOTOS = readdirSync(PHOTOS_DIR).map((file) => ({
  name: path.basename(file, '.webp'),
  mark: readFileSync(path.join(PHOTOS_DIR, file), 'base64').slice(0, 400),
}));

// The inside of the drawn phone, and the line of its clock, which a browser
// does not draw.
const PHONE = { width: 390, height: 838 };
const CLOCK = 44;
const NEAR = 2;

const ME = {
  id: 'profile-luis',
  username: 'luis',
  displayName: 'Luis Gómez',
  email: 'luis@example.com',
  role: 'user',
} as const;

// The same moment on both sides, far from midnight: the dates written on the
// screens do not depend on when this runs.
const NOW = new Date('2026-12-24T12:00:00Z');
/** The day and the hour of a page, with its timers and frames left alone. */
async function tellTime(page: Page) {
  await page.addInitScript((now) => {
    const ahead = now - Date.now();
    const RealDate = Date;
    window.Date = class extends RealDate {
      constructor(moment: number | string | Date = RealDate.now() + ahead) {
        super(moment);
      }
      static now() {
        return RealDate.now() + ahead;
      }
    } as DateConstructor;
  }, NOW.getTime());
}
const ago = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();
const person = (username: string, fullName: string) => ({
  ...testProfile(),
  id: `profile-${username}`,
  userId: `profile-${username}`,
  username,
  fullName,
});
const PEOPLE = {
  ana: person('ana', 'Ana Martín'),
  marta: person('marta', 'Marta Ruiz'),
  norte: person('norte', 'Café Norte'),
  pablo: person('pablo', 'Pablo Vega'),
  pedro: person('pedro', 'Pedro Sanz'),
  sara: person('sara', 'Sara Gil'),
};
const page1 = (data: unknown[]) => ({
  data,
  meta: { total: data.length, page: 1, limit: 10, totalPages: 1 },
});

async function openApp(
  page: Page,
  accountType: 'PERSONAL' | 'CREATOR' = 'PERSONAL',
) {
  await tellTime(page);
  await prepareAuthenticatedSession(page, {
    user: { ...ME, accountType },
    accountType,
  });
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await page.route('**/cdn.example.com/**', (route) =>
    route.fulfill({
      contentType: 'image/webp',
      body: readFileSync(
        path.join(
          PHOTOS_DIR,
          path.basename(new URL(route.request().url()).pathname),
        ),
      ),
    }),
  );
  await page.route('**/api/v1/**/unread-count**', (route) =>
    route.fulfill({ status: 200, json: { count: 0 } }),
  );
}

interface Piece {
  what: string;
  x: number;
  y: number;
  width: number;
  height: number;
  look: string;
}

/** Every word, icon and picture that can be seen inside an element. */
async function pieces(
  page: Page,
  root: string,
  down = 0,
  // The page may be moved: what is seen counts from the top of the window.
  fromWindow = false,
): Promise<Piece[]> {
  return page.evaluate(
    ({ root, down, phone, fromWindow, photos }) => {
      const frame = document.querySelector(root) as HTMLElement;
      const origin = fromWindow
        ? { x: 0, y: 0 }
        : frame.getBoundingClientRect();
      const found: {
        what: string;
        x: number;
        y: number;
        width: number;
        height: number;
        look: string;
      }[] = [];
      const add = (what: string, box: DOMRect, look: string) => {
        const x = box.x - origin.x;
        const y = box.y - origin.y + down;
        const seen =
          box.width > 1 &&
          box.height > 1 &&
          x + box.width / 2 > 0 &&
          x + box.width / 2 < phone.width &&
          y + box.height / 2 > 44 &&
          y + box.height / 2 < phone.height;
        if (seen)
          found.push({
            what,
            x,
            y,
            width: box.width,
            height: box.height,
            look,
          });
      };
      // A photograph by its name, and someone's picture by its initials.
      const pictureOf = (picture: Element) => {
        const source = decodeURIComponent(
          picture.getAttribute('src') || picture.getAttribute('poster') || '',
        );
        return (
          /<text[^>]*>([^<]+)</.exec(source)?.[1].trim() ??
          photos.find(
            ({ name, mark }) =>
              source.includes(`/${name}`) || source.includes(mark),
          )?.name ??
          'unknown'
        );
      };
      const shown = (element: Element) =>
        element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        });
      const words = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const node = words.currentNode;
        const text = node.textContent?.trim();
        const parent = node.parentElement as Element;
        if (
          !text ||
          !shown(parent) ||
          parent.closest('.sr-only, [href="#main-content"], [data-field]')
        )
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const style = getComputedStyle(parent);
        add(
          `"${text}"`,
          range.getBoundingClientRect(),
          `${Math.round(Number.parseFloat(style.fontSize))}px ${style.fontWeight} ${style.color}`,
        );
      }
      for (const field of frame.querySelectorAll<HTMLInputElement>(
        'input:not([type=file]), textarea, [data-field]',
      )) {
        if (shown(field))
          add(
            `field "${field.placeholder ?? field.textContent}"`,
            field.getBoundingClientRect(),
            getComputedStyle(field).fontSize,
          );
      }
      for (const picture of frame.querySelectorAll('svg, img, video')) {
        if (!shown(picture)) continue;
        // An icon of the set by its name, any other by its shape.
        const name =
          /lucide-[a-z0-9-]+/.exec(picture.getAttribute('class') ?? '')?.[0] ??
          (picture.getAttribute('viewBox') === '0 0 24 24'
            ? `icon ${picture.querySelector('path')?.getAttribute('d')?.slice(0, 12)}`
            : undefined);
        if (picture.tagName === 'svg' && !name) continue;
        add(
          name ?? 'picture',
          picture.getBoundingClientRect(),
          name
            ? `${getComputedStyle(picture).color} ${getComputedStyle(picture).fill}`
            : pictureOf(picture),
        );
      }
      return found.sort((a, b) => a.y - b.y || a.x - b.x);
    },
    { root, down, phone: PHONE, fromWindow, photos: PHOTOS },
  );
}

/** The post of someone, with a photograph. */
const post = (
  who: keyof typeof PEOPLE,
  photo: string,
  minutes: number,
  extra: Record<string, unknown> = {},
) =>
  testPost({
    id: `post-${who}`,
    profileId: PEOPLE[who].id,
    profile: PEOPLE[who],
    createdAt: ago(minutes),
    media: [
      {
        id: `media-${who}`,
        url: `https://cdn.example.com/${photo}.webp`,
        type: 'image',
        order: 0,
      },
    ],
    ...extra,
  });

/** What the app shows and the drawing does not, or shows elsewhere. */
function differences(app: Piece[], drawing: Piece[], near = NEAR): string[] {
  const left = [...drawing];
  const wrong: string[] = [];
  const place = (piece: Piece) =>
    `${Math.round(piece.x)},${Math.round(piece.y)} ${Math.round(piece.width)}×${Math.round(piece.height)} ${piece.look}`;
  for (const piece of app) {
    const distance = (other: Piece) =>
      Math.hypot(other.x - piece.x, other.y - piece.y);
    const same = left
      .filter(({ what }) => what === piece.what)
      .sort((a, b) => distance(a) - distance(b))[0];
    if (!same) {
      wrong.push(`${piece.what} is missing (${place(piece)})`);
      continue;
    }
    left.splice(left.indexOf(same), 1);
    const isNear = (['x', 'y', 'width', 'height'] as const).every(
      (side) => Math.abs(same[side] - piece[side]) <= near,
    );
    if (!isNear || same.look !== piece.look)
      wrong.push(`${piece.what}: app ${place(piece)} | drawn ${place(same)}`);
  }
  for (const piece of left)
    wrong.push(`${piece.what} is not in the app (${place(piece)})`);
  return wrong;
}

/** The drawing on a public page, still and at the size of a phone. */
async function drawn(
  app: Page,
  url: string,
  part = 0,
  // On the front page, whose post is picked.
  author?: string,
  // Someone else's browser: nobody is signed in there.
  browser: Browser | null = app.context().browser(),
): Promise<Piece[]> {
  if (!browser) throw new Error('The browser is gone.');
  const context = await browser.newContext({
    baseURL: new URL(app.url()).origin,
    locale: 'es-ES',
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 1000 },
  });
  const guest = await context.newPage();
  await tellTime(guest);
  await prepareGuestSession(guest);
  await guest.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await guest.goto(url);
  const phone = guest
    .locator(author ? '[data-m=why] .landing-phone' : '.landing-phone')
    .nth(part);
  await phone.waitFor();
  if (author) await guest.getByRole('button', { name: author }).click();
  await phone.evaluate((element) => {
    element.id = 'measured';
  });
  await guest.addStyleTag({
    content: '#measured { width: 406px !important; }',
  });
  await phone.scrollIntoViewIfNeeded();
  await phone.locator('.landing-phone-screen > *').first().waitFor();
  await guest.evaluate(() => document.fonts.ready);
  // The pictures on the screen of the phone are asked for when they are about
  // to be seen, and someone's picture is only shown once it has arrived.
  const arePicturesHere = () =>
    phone.locator('.landing-phone-screen').evaluate((screen) => {
      const seen = screen.getBoundingClientRect();
      const pictures = [...screen.querySelectorAll('img')].filter((picture) => {
        const { top, height } = picture.getBoundingClientRect();
        const middle = top + height / 2;
        return middle > seen.top && middle < seen.bottom;
      });
      return pictures.every(
        (one) =>
          one.complete &&
          one.naturalWidth > 0 &&
          !one.matches('.transition-opacity.opacity-0'),
      );
    });
  await expect.poll(arePicturesHere, { timeout: 15_000 }).toBe(true);
  await guest.waitForTimeout(400);
  const found = await pieces(guest, '#measured .landing-phone-screen');
  await context.close();
  return found;
}

/** The app's socket, answered from here: what is sent arrives at once. */
async function openSocket(page: Page) {
  const waiting: string[] = [];
  let wake: () => void = () => {};
  const send = (events: [string, unknown][]) => {
    waiting.push(
      ...events.map((event) => `42/events,${JSON.stringify(event)}`),
    );
    wake();
  };
  await page.route('**/socket.io/**', async (route) => {
    const request = route.request();
    const answer = (body: string) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body });
    if (request.method() === 'POST') {
      if (request.postData()?.startsWith('40/events')) {
        waiting.push('40/events,{"sid":"socket-1"}');
        wake();
      }
      return answer('ok');
    }
    if (!request.url().includes('sid='))
      return answer(
        '0{"sid":"engine-1","upgrades":[],"pingInterval":25000,"pingTimeout":60000,"maxPayload":1000000}',
      );
    // Held until there is something to tell.
    if (!waiting.length)
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    return answer(waiting.splice(0).join('\x1e'));
  });
  return send;
}

test.use({
  viewport: { width: PHONE.width, height: PHONE.height - CLOCK },
  locale: 'es-ES',
  contextOptions: { reducedMotion: 'reduce' },
});

test('home', async ({ page }) => {
  await openApp(page);
  const stories = (['marta', 'ana', 'sara', 'pedro'] as const).map(
    (who, index) => ({
      id: `story-${who}`,
      profileId: PEOPLE[who].id,
      profile: PEOPLE[who],
      url: 'https://cdn.example.com/road.webp',
      mediaType: 'image',
      createdAt: ago(120),
      expiresAt: ago(-1300),
      isViewed: index > 1,
      _count: { views: 0 },
    }),
  );
  await page.route('**/api/v1/stories**', (route) =>
    route.fulfill({ status: 200, json: stories }),
  );
  const captions = {
    marta: 'La última luz del día',
    norte: 'Hoy, tarta de frambuesa',
    sara: 'Un día en la sierra',
  };
  const posts = [
    post('marta', 'clouds', 125, { caption: captions.marta }),
    post('norte', 'cake', 65, {
      caption: captions.norte,
      isPromoted: true,
      promotionId: 'promotion-1',
    }),
    post('sara', 'lake', 305, { caption: captions.sara }),
  ];
  await page.route('**/api/v1/feed/**', (route) =>
    route.fulfill({ status: 200, json: page1(posts) }),
  );
  await page.goto('/');
  await page.getByText('Marta Ruiz').first().waitFor();
  await page.waitForTimeout(600);

  for (const [index, who] of (['marta', 'norte', 'sara'] as const).entries()) {
    if (index > 0) {
      // Moved until the post is a little under the bar at the top.
      await page.getByText(captions[who]).first().scrollIntoViewIfNeeded();
      await page
        .getByText(PEOPLE[who].fullName, { exact: true })
        .evaluate((name) => {
          const card = name.closest('.glass-panel-post') as HTMLElement;
          window.scrollBy(0, card.getBoundingClientRect().top - 64);
        });
      await page.waitForTimeout(300);
    }
    // The drawing shows one post at a time, with nothing of the others.
    await page.evaluate((name) => {
      for (const card of document.querySelectorAll<HTMLElement>(
        '.glass-panel-post',
      ))
        card.style.visibility = card.textContent?.includes(name)
          ? ''
          : 'hidden';
    }, PEOPLE[who].fullName);
    await page.waitForTimeout(300);
    const app = await pieces(page, 'body', CLOCK, true);
    expect
      .soft(
        differences(app, await drawn(page, '/', 0, PEOPLE[who].fullName)),
        who,
      )
      .toEqual([]);
  }
});

test('frames', async ({ page }) => {
  await openApp(page);
  await page.route('**/api/v1/posts/frames**', (route) =>
    route.fulfill({
      status: 200,
      json: page1([
        post('sara', 'lake', 120, {
          type: 'FRAME',
          caption: 'Un día en la sierra',
          likesCount: 12400,
          _count: { likes: 12400, comments: 318 },
        }),
      ]),
    }),
  );
  await page.goto('/frames');
  await page.getByText('Un día en la sierra').waitFor();
  await page.waitForTimeout(600);
  const app = await pieces(page, 'body', CLOCK);
  expect(differences(app, await drawn(page, '/features', 1))).toEqual([]);
});

test('direct', async ({ page }) => {
  await openApp(page);
  // The times are written in the zone of the browser.
  const at = (time: string) => {
    const [hours, minutes] = time.split(':').map(Number);
    const moment = new Date(NOW);
    moment.setHours(hours, minutes, 0, 0);
    return moment.toISOString();
  };
  const message = (
    index: number,
    mine: boolean,
    time: string,
    extra: Record<string, unknown>,
  ) => ({
    id: `message-${index}`,
    content: '',
    createdAt: at(time),
    updatedAt: at(time),
    senderId: mine ? ME.id : PEOPLE.ana.id,
    sender: mine ? { id: ME.id, username: ME.username } : PEOPLE.ana,
    conversationId: 'conv-1',
    isDeleted: false,
    ...extra,
  });
  const messages = [
    message(0, false, '18:13', { content: '¿Quedamos el sábado?' }),
    message(1, true, '18:15', { content: '¡Sí! ¿A las 12?' }),
    message(2, false, '18:16', {
      content: 'Mira qué sitio',
      url: 'https://cdn.example.com/valley.webp',
      mediaType: 'image',
    }),
    message(3, false, '18:18', { content: 'Llevo la cámara' }),
    message(4, true, '18:19', { content: '¡Allí nos vemos!' }),
  ];
  const conversation = {
    id: 'conv-1',
    isGroup: false,
    name: null,
    createdAt: ago(900),
    updatedAt: ago(9),
    unreadCount: 0,
    participants: [
      {
        id: 'participant-me',
        conversationId: 'conv-1',
        profileId: ME.id,
        profile: { id: ME.id, username: ME.username, avatar: null },
      },
      {
        id: 'participant-ana',
        conversationId: 'conv-1',
        profileId: PEOPLE.ana.id,
        profile: PEOPLE.ana,
      },
    ],
    messages: [messages[4]],
  };
  await page.route('**/api/v1/chat/conversations**', (route) => {
    const url = route.request().url();
    if (url.includes('/messages'))
      return route.fulfill({ status: 200, json: messages });
    if (url.includes('unread-count'))
      return route.fulfill({ status: 200, json: { count: 0 } });
    if (url.includes('/conversations/page'))
      return route.fulfill({
        status: 200,
        json: { items: [conversation], nextCursor: null },
      });
    return route.fulfill({
      status: 200,
      json: /conversations\/conv-1(\?|$)/.test(url)
        ? conversation
        : [conversation],
    });
  });
  await page.goto('/direct/inbox');
  await page.getByText('Ana Martín').first().click();
  await page.getByText('¡Allí nos vemos!').last().waitFor();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(900);
  const app = await pieces(page, 'body', CLOCK);
  expect(differences(app, await drawn(page, '/features', 2))).toEqual([]);
});

test.describe('over the whole screen', () => {
  // The video of a live goes under the clock too.
  test.use({ viewport: PHONE });

  test('live', async ({ page }) => {
    await openApp(page);
    await page.routeWebSocket(/livekit/, () => {});
    await page.route(/livekit\.(cloud|e2e\.invalid)/, () => {});
    await page.route('**/api/v1/live/**', (route) =>
      route.fulfill({
        status: 200,
        json: {
          token: 'test-token',
          title: 'Concierto en directo',
          host: { profile: { username: 'pedro', avatar: null } },
        },
      }),
    );
    const send = await openSocket(page);
    await page.goto('/live/stream-1');
    await showScene(page);
    const comments = [
      ['marta', 'Qué bien suena'],
      ['pablo', '¿Tocas otra?'],
      ['sara', 'Esta me encanta'],
      ['ana', 'Saludos desde Cádiz'],
    ] as const;
    send([
      ['live:viewer_count_update', { streamId: 'stream-1', viewerCount: 231 }],
      ...comments.map(([who, message], index): [string, unknown] => [
        'live:chat_message',
        { id: `comment-${index}`, message, profile: PEOPLE[who] },
      ]),
    ]);
    await page.getByText('Saludos desde Cádiz').waitFor();
    await page.waitForTimeout(600);
    const app = await pieces(page, 'body');
    expect(differences(app, await drawn(page, '/features', 3))).toEqual([]);
  });
});

test('creator', async ({ page }) => {
  await openApp(page, 'CREATOR');
  const views = [
    900, 1160, 1420, 1680, 1460, 1720, 1980, 2240, 2020, 2280, 2540, 2800, 2580,
    2840,
  ];
  await page.route('**/api/v1/creator/**', (route) => {
    const url = route.request().url();
    if (url.includes('activity-chart'))
      return route.fulfill({
        status: 200,
        json: views.map((count, day) => ({
          date: ago((views.length - 1 - day) * 1440).slice(0, 10),
          likes: 0,
          comments: 0,
          views: count,
          followers: 0,
        })),
      });
    if (url.includes('creator/stats'))
      return route.fulfill({
        status: 200,
        json: {
          followerCount: 18400,
          followerGrowth: 12,
          totalReach: 142000,
          engagementRate: 6.4,
          totalLikes: 96200,
        },
      });
    return route.fulfill({ status: 200, json: page1([]) });
  });
  await page.goto('/creator/overview');
  await page.getByText('18.400').waitFor();
  await page.waitForTimeout(1800);
  const app = await pieces(page, 'body', CLOCK);
  expect(differences(app, await drawn(page, '/features', 4))).toEqual([]);
});

// Most see the public pages on an iPhone, whose browser lays some boxes out in
// its own way.
test('Safari draws the phones as Chrome does', async ({ page }) => {
  await page.goto('/features');
  const safari = await webkit.launch();
  for (const part of [0, 1, 2, 3, 4]) {
    const [here, there] = await Promise.all([
      drawn(page, '/features', part),
      drawn(page, '/features', part, undefined, safari),
    ]);
    expect(here.length).toBeGreaterThan(5);
    // Each writes colours and draws letters its own way, so a word is wider in
    // one than in the other and moves what stands beside it. What each phone
    // holds, and where it stands from top to bottom, is the same.
    const places = (all: Piece[]) =>
      all.map((one) => ({ ...one, x: 0, width: 0, look: '' }));
    expect
      .soft(differences(places(here), places(there), 3), `phone ${part}`)
      .toEqual([]);
  }
  await safari.close();
});
