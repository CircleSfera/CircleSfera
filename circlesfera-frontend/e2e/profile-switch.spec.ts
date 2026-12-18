import { expect, type Locator, type Page, test } from '@playwright/test';
import es from '../src/locales/es.json' with { type: 'json' };
import {
  prepareAuthenticatedSession,
  type ScenarioUser,
  testProfile,
} from './helpers/session';

/**
 * One person with several Profiles, on a phone and on desktop: a second
 * Profile is created from Settings, the app switches to it and acts as it,
 * then switches back to the first Profile from the own profile page and to
 * the second again from Settings.
 *
 * The API is replaced in the page by a small server that keeps the account's
 * Profiles and the one the session is on, as the backend does: creating adds
 * a Profile to the account, switching to one of its Profiles moves the
 * session there, and switching to any other id is refused.
 */
const text = es.settings.profiles;
const SECOND_NAME = 'Tienda de prueba';

// Captures of each step go to this folder when it is given.
const SHOTS = process.env.PROFILE_SWITCH_SHOTS;

async function capture(page: Page, name: string) {
  if (SHOTS) {
    await page.screenshot({
      path: `${SHOTS}/${name}.png`,
      animations: 'disabled',
    });
  }
}

interface AccountProfile {
  id: string;
  username: string;
  fullName: string;
}

function serveAccount(page: Page, identity: ScenarioUser) {
  const account = {
    profiles: [
      {
        id: identity.id,
        username: identity.username,
        fullName: identity.displayName,
      },
    ] as AccountProfile[],
    currentId: identity.id,
    created: [] as unknown[],
    switches: [] as string[],
  };
  const current = () =>
    account.profiles.find((profile) => profile.id === account.currentId);
  const asProfile = (profile: AccountProfile) =>
    testProfile(
      { userId: identity.id },
      {
        ...identity,
        id: profile.id,
        username: profile.username,
        displayName: profile.fullName,
      },
    );
  const owned = (profile: AccountProfile) => ({
    id: profile.id,
    username: profile.username,
    fullName: profile.fullName,
    avatar: null,
    accountType: 'PERSONAL',
    verificationLevel: 'BASIC',
    isAccountBanned: false,
    isSuspended: false,
    suspendedUntil: null,
    _count: { posts: 0, followers: 0, following: 0 },
  });

  return page
    .route(/\/api\/v1\/(profiles|users\/me|sign-ins)(\/|\?|$)/, (route) => {
      const request = route.request();
      const method = request.method();
      const path = new URL(request.url()).pathname.replace(/^.*\/api\/v1/, '');
      const me = current();
      if (!me) return route.fulfill({ status: 401, json: {} });

      if (method === 'GET' && path === '/profiles/me') {
        return route.fulfill({ status: 200, json: asProfile(me) });
      }
      if (method === 'GET' && path === '/users/me') {
        return route.fulfill({
          status: 200,
          json: {
            id: identity.id,
            email: identity.email,
            profile: asProfile(me),
          },
        });
      }
      if (method === 'GET' && path === '/profiles/my-profiles') {
        return route.fulfill({
          status: 200,
          json: account.profiles.map(owned),
        });
      }
      if (method === 'GET' && path.startsWith('/profiles/check-username/')) {
        const name = decodeURIComponent(path.split('/').pop() ?? '');
        const taken = account.profiles.some(
          (profile) => profile.username === name,
        );
        return route.fulfill({
          status: 200,
          json: { available: !taken, message: '' },
        });
      }
      if (method === 'POST' && path === '/profiles') {
        const body = request.postDataJSON() as {
          username: string;
          fullName?: string;
        };
        account.created.push(body);
        const profile = {
          id: `${identity.id}-${account.profiles.length + 1}`,
          username: body.username,
          fullName: body.fullName ?? '',
        };
        account.profiles.push(profile);
        return route.fulfill({ status: 201, json: owned(profile) });
      }
      if (method === 'POST' && path.startsWith('/profiles/switch/')) {
        const id = decodeURIComponent(path.split('/').pop() ?? '');
        account.switches.push(id);
        const target = account.profiles.find((profile) => profile.id === id);
        if (!target) {
          return route.fulfill({
            status: 403,
            json: { statusCode: 403, errorCode: 'FORBIDDEN_ACCESS' },
          });
        }
        account.currentId = target.id;
        return route.fulfill({
          status: 201,
          json: { message: 'Profile switched successfully', profile: target },
        });
      }
      if (method === 'GET' && path === '/sign-ins') {
        // Every Profile shares the sign-in the session was opened with.
        return route.fulfill({
          status: 200,
          json: account.profiles.map((profile) => ({
            profileId: profile.id,
            username: profile.username,
            signIn: {
              id: 'sign-in-1',
              email: identity.email,
              emailVerified: true,
              shared: account.profiles.length > 1,
              current: true,
            },
          })),
        });
      }
      const single = /^\/profiles\/([^/]+)$/.exec(path);
      if (method === 'GET' && single) {
        const profile = account.profiles.find(
          (one) => one.username === decodeURIComponent(single[1]),
        );
        return profile
          ? route.fulfill({ status: 200, json: asProfile(profile) })
          : route.fulfill({ status: 404, json: { statusCode: 404 } });
      }
      return route.fallback();
    })
    .then(() => account);
}

// The app acts as this Profile: the navigation leads to it, its own profile
// page shows its name and offers to switch from it, and the account's list
// marks it as the current one.
async function expectActingAs(
  page: Page,
  { username, name }: { username: string; name: string },
  other: string,
  step: string,
) {
  const profileLink = page.getByRole('link', {
    name: es.nav.profile,
    exact: true,
  });
  await expect(profileLink).toHaveAttribute('href', `/${username}`);
  await profileLink.click();
  await expect(page).toHaveURL(new RegExp(`/${username}$`));

  const switcher = page.getByRole('button', {
    name: text.switcher_open_a11y.replace('{{username}}', username),
  });
  await expect(switcher).toBeVisible();
  await expect(
    page.getByText(name, { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await capture(page, `${step}-profile`);

  await switcher.click();
  const dialog = page.getByRole('dialog', { name: text.switcher_title });
  await expect(dialog.locator('[aria-current="true"]')).toContainText(
    `@${username}`,
  );
  await expect(
    dialog.getByRole('button', {
      name: text.switch_a11y.replace('{{username}}', other),
    }),
  ).toBeVisible();
  await capture(page, `${step}-switcher`);
  return dialog;
}

// Tapping the control asks to switch to the expected Profiles, in order, the
// switch is accepted, and the app starts again on the home page.
async function switchesWith(
  page: Page,
  control: Locator,
  account: { switches: string[] },
  expected: string[],
) {
  const answered = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname.includes('/profiles/switch/') &&
      res.request().method() === 'POST',
  );
  await control.click();
  const response = await answered;
  expect(account.switches).toEqual(expected);
  expect(response.status()).toBe(201);
  await page.waitForURL((url) => url.pathname === '/');
}

for (const [label, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test(`creates a second Profile and switches between both on ${label}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { user } = await prepareAuthenticatedSession(page, {
      scenario: 'switch',
    });
    const account = await serveAccount(page, user);
    const first = user.username;
    const second = `${first}b`;

    // Create the second Profile from Settings; it shares the sign-in.
    await page.goto('/accounts/profiles');
    await expect(page.locator('[aria-current="true"]')).toContainText(
      `@${first}`,
    );
    await page.getByRole('button', { name: text.create }).click();
    await page.getByLabel(text.form.username).fill(second);
    await expect(
      page.getByText(
        text.form.username_available.replace('{{username}}', second),
      ),
    ).toBeVisible();
    await page.getByLabel(text.form.full_name).fill(SECOND_NAME);
    await page
      .getByText(es.settings.signIns.create.share, { exact: true })
      .click();
    await expect(
      page.getByRole('radio', { name: es.settings.signIns.create.share }),
    ).toBeChecked();
    await capture(page, `${label}-1-form`);

    // Creating switches to it and starts the app again on the home page.
    const secondId = `${user.id}-2`;
    await switchesWith(
      page,
      page.getByRole('button', { name: text.form.submit }),
      account,
      [secondId],
    );
    expect(account.created).toEqual([
      expect.objectContaining({ username: second, fullName: SECOND_NAME }),
    ]);

    const dialog = await expectActingAs(
      page,
      { username: second, name: SECOND_NAME },
      first,
      `${label}-2`,
    );

    // Back to the first Profile from the switcher of the own profile page.
    await switchesWith(
      page,
      dialog.getByRole('button', {
        name: text.switch_a11y.replace('{{username}}', first),
      }),
      account,
      [secondId, user.id],
    );
    await expectActingAs(
      page,
      { username: first, name: user.displayName },
      second,
      `${label}-3`,
    );

    // And to the second again from the list in Settings.
    await page.goto('/accounts/profiles');
    await expect(page.locator('[aria-current="true"]')).toContainText(
      `@${first}`,
    );
    await switchesWith(
      page,
      page.getByRole('button', {
        name: text.switch_a11y.replace('{{username}}', second),
      }),
      account,
      [secondId, user.id, secondId],
    );
    await page.goto('/accounts/profiles');
    await expect(page.locator('[aria-current="true"]')).toContainText(
      `@${second}`,
    );
    await capture(page, `${label}-4-settings`);
  });
}
