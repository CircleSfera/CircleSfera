import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { beforeAll, describe, expect, it } from 'vitest';
import { RouteAccessFixtureModule } from './common/testing/route-access.fixture.js';
import { HOST_CONTRACT_PATHS } from './helpdesk-integration/helpdesk-host-paths.js';

// CircleSfera is used with an account: every route asks for a
// session, but the short list below, each with why it is open. A route added
// without a session guard, or one moved to JwtOptionalGuard, fails here until
// it is written into that list with its reason. The routes are those the
// application mounts: every controller reached from AppModule, whatever its
// file is called, with the routes its classes inherit.

// The guards that refuse a request without a session (401).
const SESSION_GUARDS = new Set(['JwtAuthGuard', 'AdminJwtAuthGuard']);

// What anyone may reach without signing in, and why. Paths are under
// /api/v1.
const PUBLIC_ROUTES: Record<string, string> = {
  // To enter: sign-up, sign-in, email verification and password reset.
  'POST /auth/register': 'sign-up',
  'POST /auth/login': 'sign-in',
  'POST /auth/refresh': 'sign-in: renews the session from its own cookie',
  'POST /auth/verify-email': 'email verification',
  'POST /auth/request-reset': 'password reset',
  'POST /auth/reset-password': 'password reset',
  // Whoever lost the second step cannot sign in: the link of an email, which
  // also asks for the password to confirm.
  'POST /2fa/reset/link': 'second step reset, with the link of its email',
  'POST /2fa/reset/confirm': 'second step reset: that link and the password',
  'POST /2fa/reset/stop-by-link': 'second step reset: that link stops it',
  'POST /auth/passkey/login-options': 'sign-in with a passkey',
  'POST /auth/passkey/login-verify': 'sign-in with a passkey',
  'GET /profiles/check-username/:username': 'sign-up: is the name free',
  'GET /csrf-token': 'the token every write needs, before signing in too',
  'GET /auth/registration': 'whether an account can be created now',
  'POST /waitlist': 'the waiting list',
  'POST /waitlist/leave': 'the link of an email that leaves the waiting list',
  'POST /waitlist/invitation': 'the link of an email that invites to sign up',
  'POST /newsletter/unsubscribe': 'the unsubscribe link of an email',
  // Staff sign in on their own host (AdminIdentity).
  'POST /admin-auth/access': 'staff sign-in',
  'POST /admin-auth/enrol': 'staff sign-in',
  'POST /admin-auth/login': 'staff sign-in',
  'POST /admin-auth/mfa/verify': 'staff sign-in',
  'POST /admin-auth/refresh': 'staff sign-in',
  'POST /admin-auth/passkeys/login': 'staff sign-in',
  'POST /admin-auth/passkeys/login/options': 'staff sign-in',
  // Pricing: the payment provider requires it public.
  'GET /payments/plans': 'pricing',
  // The help centre and the report of illegal content (DSA article 16).
  'GET /help/articles': 'help centre',
  'GET /help/articles/:slug': 'help centre',
  'POST /help/articles/:slug/feedback': 'help centre',
  'POST /illegal-content-notices': 'DSA article 16: anyone may report',
  // Who cannot sign in (no account yet, locked out, suspended) can still ask
  // for help: bot check and throttling, never attached to an account, and
  // answered by email. Reading requests still needs a session.
  'POST /support/guest-tickets': 'help for who cannot sign in',
  // The appeal of a blocked account, with the token its refused sign-in gave.
  'POST /appeals': 'appeal of a blocked account',
  // The GDPR export, downloaded with its own token.
  'GET /users/gdpr/exports/:id/download': 'GDPR export by its own token',
  // Health and status.
  'GET /': 'the service answers',
  'GET /health': 'health',
  'GET /health/liveness': 'health',
  'GET /health/readiness': 'health',
  'GET /health/services': 'status',
  // Shared links and search engines: CircleSfera's own pages, and the
  // preview card of a public Profile or post, nothing more.
  'GET /sitemap.xml': 'search engines',
  'GET /sitemap/:kind/:page': 'search engines',
  'GET /robots.txt': 'search engines',
  'GET /og': 'preview card of a shared link',
  'GET /og-image/post/:id': 'preview card of a shared link',
  'GET /og-image/profile/:username': 'preview card of a shared link',
  'GET /og-image/plain': 'preview card of a shared link: names no one',
  'GET /.well-known/apple-app-site-association': 'app links (iOS)',
  'GET /.well-known/assetlinks.json': 'app links (Android)',
  // Not content: measurements and flags, which take a session when there is
  // one.
  'POST /analytics/events': 'measurement events',
  'POST /analytics/events/batch': 'measurement events',
  'POST /analytics/batch': 'measurement events',
  'GET /experiments/my-flags': 'experiment flags',
  'POST /business-stats/:profileId/events': 'Business measurement events',
  'GET /push/public-key': 'the public key for push subscriptions',
  // The proxy asks it for each stored file. Open to the guards because a
  // staff site sends a staff session, not a person's, and a native app sends
  // a grant its session asked for in the file's address: it refuses a
  // request with none of them itself, then decides by the file.
  'GET /media/auth-check':
    'per-file check of the proxy: refuses a request without a session or a grant itself',
  // Signed by who sends them, not by a session.
  'POST /payments/webhook': 'signed by the payment provider',
  'POST /live/livekit/webhook': 'signed by LiveKit',
  'POST /slack/commands': 'signed by Slack (SlackGuard)',
  'POST /slack/interactions': 'signed by Slack (SlackGuard)',
  'POST /helpdesk/inbound/email': 'inbound email, by its token',
  ...Object.fromEntries(
    HOST_CONTRACT_PATHS.map((contract) => [
      `POST /helpdesk-host/${contract}`,
      'signed by the Help Desk (HelpdeskHostSignatureGuard)',
    ]),
  ),
  'POST /security/csp-report': 'reports the browsers send',
};

// The content routes closed without a session: a Profile, post, story, highlight,
// comment, poll or Q&A is read with a session only.
const CONTENT_ROUTES = [
  'GET /feed/foryou',
  'GET /posts',
  'GET /posts/frames',
  'GET /posts/user/:username',
  'GET /posts/user/:username/tagged',
  'GET /posts/tags/:tag',
  'GET /posts/:id/why',
  'GET /posts/:id',
  'GET /posts/:postId/comments',
  'GET /profiles/search',
  'GET /profiles/:username',
  'GET /stories',
  'GET /stories/user/:username',
  'GET /highlights/profile/:profileId',
  'GET /highlights/user/:profileId',
  'GET /highlights/:id',
  'GET /interactive/poll/:id',
  'GET /interactive/qna/:id',
  'GET /studio-templates/of-post/:postId',
];

type Route = { key: string; guards: string[]; where: string };

type Class = { name: string; prototype: Record<string, unknown> };

// A module as Nest takes it in `imports`: a class, a dynamic module (its own
// `imports` and `controllers` beside the class's), a promise of one, or a
// forward reference.
type SettledModuleRef =
  | Class
  | { module: Class; imports?: ModuleRef[]; controllers?: Class[] }
  | { forwardRef: () => ModuleRef };
type ModuleRef = SettledModuleRef | Promise<SettledModuleRef>;

// Every controller the module and what it imports mount.
async function controllersOf(
  root: ModuleRef,
  seen = new Set<unknown>(),
  found = new Set<Class>(),
): Promise<Set<Class>> {
  let ref: SettledModuleRef = await root;
  if (ref && 'forwardRef' in ref) ref = await ref.forwardRef();
  if (!ref || seen.has(ref)) return found;
  seen.add(ref);

  const cls = 'module' in ref ? ref.module : (ref as Class);
  const dynamic = 'module' in ref ? ref : { imports: [], controllers: [] };
  for (const controller of [
    ...((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, cls) ??
      []) as Class[]),
    ...(dynamic.controllers ?? []),
  ]) {
    found.add(controller);
  }
  for (const child of [
    ...((Reflect.getMetadata(MODULE_METADATA.IMPORTS, cls) ??
      []) as ModuleRef[]),
    ...(dynamic.imports ?? []),
  ]) {
    await controllersOf(child, seen, found);
  }
  return found;
}

// The methods of a class, its own and those it inherits, nearest first.
function methodNames(cls: Class): string[] {
  const names = new Set<string>();
  for (
    let proto: object | null = cls.prototype;
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)
  ) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key !== 'constructor') names.add(key);
    }
  }
  return [...names];
}

const asList = (value: unknown): string[] =>
  Array.isArray(value) ? value : [value === undefined ? '' : String(value)];

function joinPath(base: string, sub: string): string {
  const joined = `/${base}/${sub}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
}

const guardNames = (target: object): string[] =>
  (
    (Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as { name: string }[]
  ).map((g) => g.name);

async function routesOf(root: ModuleRef): Promise<Route[]> {
  const routes: Route[] = [];
  for (const cls of await controllersOf(root)) {
    const base = Reflect.getMetadata(PATH_METADATA, cls);
    if (base === undefined) continue;
    const classGuards = guardNames(cls);
    for (const key of methodNames(cls)) {
      const handler = cls.prototype[key];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler);
      if (method === undefined) continue;
      const guards = [...classGuards, ...guardNames(handler)];
      for (const b of asList(base)) {
        for (const p of asList(Reflect.getMetadata(PATH_METADATA, handler))) {
          routes.push({
            key: `${RequestMethod[method]} ${joinPath(b, p)}`,
            guards,
            where: `${cls.name}.${key}`,
          });
        }
      }
    }
  }
  return routes;
}

const needsSession = (route: Route) =>
  route.guards.some((g) => SESSION_GUARDS.has(g));

// Loading every controller of the backend takes longer than the default five
// seconds on a busy machine.
describe('Who may reach each route', { timeout: 60_000 }, () => {
  let routes: Route[];

  beforeAll(async () => {
    const { AppModule } = await import('./app.module.js');
    routes = await routesOf(AppModule as unknown as ModuleRef);
  }, 60_000);

  it('reads every route of the backend', () => {
    expect(routes.length).toBeGreaterThan(300);
  });

  it('finds a controller whatever its file is called, through a dynamic module, with its inherited routes', async () => {
    const fixture = await routesOf(
      RouteAccessFixtureModule as unknown as ModuleRef,
    );
    const open = fixture
      .filter((r) => !needsSession(r))
      .map((r) => r.key)
      .sort();
    expect(open).toEqual([
      'GET /fixture-inner/mounted',
      'GET /fixture/inherited',
      'GET /fixture/own',
    ]);
    expect(fixture.find((r) => r.key === 'GET /fixture/safe')?.guards).toEqual([
      'JwtAuthGuard',
    ]);
  });

  it('asks for a session on every route but the listed public ones', () => {
    const open = routes
      .filter((r) => !needsSession(r) && !(r.key in PUBLIC_ROUTES))
      .map((r) => `${r.key} (${r.where}) [${r.guards.join(', ')}]`);
    expect(open).toEqual([]);
  });

  it('keeps no public route in the list that no longer exists or now asks for a session', () => {
    const stale = Object.keys(PUBLIC_ROUTES).filter(
      (key) => !routes.some((r) => r.key === key && !needsSession(r)),
    );
    expect(stale).toEqual([]);
  });

  it.each(CONTENT_ROUTES)('asks for a session to read %s', (key) => {
    const route = routes.filter((r) => r.key === key);
    expect(route.length, `${key} is a route`).toBeGreaterThan(0);
    for (const r of route) {
      expect(r.guards, r.where).toContain('JwtAuthGuard');
      expect(r.guards, r.where).not.toContain('JwtOptionalGuard');
    }
  });
});
