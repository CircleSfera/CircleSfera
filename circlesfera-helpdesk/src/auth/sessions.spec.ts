import { generateSync } from 'otplib';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type EnrolledAgent,
  type Helpdesk,
  sessionCookieOf,
  startHelpdesk,
  useClock,
  WEB_ORIGIN,
} from '../testing/helpdesk-app.js';
import { AUTH_THROTTLE_LIMIT } from './auth.module.js';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_TOUCH_MS,
} from './sessions.service.js';

const HOUR = 60 * 60 * 1000;

describe('sessions and what guards the routes', () => {
  let helpdesk: Helpdesk;
  let clock: ReturnType<typeof useClock>;
  let agent: EnrolledAgent;

  beforeEach(async () => {
    clock = useClock();
    helpdesk = await startHelpdesk();
    await helpdesk.organization('acme');
    agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
  });

  afterEach(async () => {
    await helpdesk.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Another session of the same agent, as from another device. */
  async function anotherSession(): Promise<string> {
    clock.advance(30_000);
    const challenge = await helpdesk.passwordStep(agent);
    const response = await helpdesk.post('/auth/second-factor', {
      challenge,
      code: generateSync({ secret: agent.secret }),
    });
    return sessionCookieOf(response);
  }

  describe('a session', () => {
    it('ends after 12 hours without use', async () => {
      clock.advance(SESSION_IDLE_MS - 1);
      const justBefore = await helpdesk.get('/auth/me', agent.cookie);
      clock.advance(SESSION_IDLE_MS);
      const after = await helpdesk.get('/auth/me', agent.cookie);

      expect(justBefore.status).toBe(200);
      expect(after.status).toBe(401);
      expect(after.body.code).toBe('not_signed_in');
    });

    it('lives on while it is used, up to 7 days from its start', async () => {
      // Used every 11 hours: never idle for 12.
      let elapsed = 0;
      while (elapsed + 11 * HOUR < SESSION_ABSOLUTE_MS) {
        clock.advance(11 * HOUR);
        elapsed += 11 * HOUR;
        expect((await helpdesk.get('/auth/me', agent.cookie)).status).toBe(200);
      }
      clock.advance(SESSION_ABSOLUTE_MS - elapsed);

      const response = await helpdesk.get('/auth/me', agent.cookie);

      expect(response.status).toBe(401);
    });

    it('writes its last use at most once a minute', async () => {
      const [session] = helpdesk.prisma.rows('helpdeskAgentSession');
      const started = session.lastSeenAt.getTime();
      clock.advance(SESSION_TOUCH_MS - 1);
      await helpdesk.get('/auth/me', agent.cookie);
      expect(session.lastSeenAt.getTime()).toBe(started);
      clock.advance(1);
      await helpdesk.get('/auth/me', agent.cookie);
      expect(session.lastSeenAt.getTime()).toBe(Date.now());
    });

    it('ends when the agent signs out, and the cookie is cleared', async () => {
      const other = await anotherSession();

      const signOut = await helpdesk.post('/auth/sign-out', {}, agent.cookie);
      const after = await helpdesk.get('/auth/me', agent.cookie);
      const otherAfter = await helpdesk.get('/auth/me', other);

      expect(signOut.status).toBe(204);
      const cleared = (signOut.headers['set-cookie'] as unknown as string[])[0];
      expect(cleared).toMatch(/^helpdesk_session=;/);
      expect(cleared).toContain('Expires=Thu, 01 Jan 1970');
      expect(after.status).toBe(401);
      // Only this session.
      expect(otherAfter.status).toBe(200);
    });

    it('ends everywhere when the agent signs out everywhere', async () => {
      const other = await anotherSession();
      const bob = await helpdesk.enrolledAgent('acme', 'bob@example.com');

      const response = await helpdesk.post(
        '/auth/sign-out-everywhere',
        {},
        other,
      );

      expect(response.status).toBe(204);
      expect((await helpdesk.get('/auth/me', agent.cookie)).status).toBe(401);
      expect((await helpdesk.get('/auth/me', other)).status).toBe(401);
      // Another agent's sessions are not touched.
      expect((await helpdesk.get('/auth/me', bob.cookie)).status).toBe(200);
      const kinds = helpdesk.prisma
        .rows('helpdeskAgentAuthEvent')
        .map((event) => event.kind);
      expect(kinds).toContain('SIGNED_OUT_EVERYWHERE');
    });

    it('stops working when its agent is disabled', async () => {
      helpdesk.prisma.rows('helpdeskAgent')[0].disabledAt = new Date();

      const response = await helpdesk.get('/auth/me', agent.cookie);

      expect(response.status).toBe(401);
    });

    it('is not opened by a token that is not one', async () => {
      const response = await helpdesk.get(
        '/auth/me',
        'helpdesk_session=forged-token',
      );

      expect(response.status).toBe(401);
    });

    it('is sent Secure outside development and test', async () => {
      await helpdesk.close();
      helpdesk = await startHelpdesk({ NODE_ENV: 'production' });
      await helpdesk.organization('acme');

      const enrolled = await helpdesk.enrolledAgent('acme', 'ada@example.com');

      expect(enrolled.cookie).toMatch(/^helpdesk_session=/);
      const challenge = await (async () => {
        clock.advance(30_000);
        return helpdesk.passwordStep(enrolled);
      })();
      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: generateSync({ secret: enrolled.secret }),
      });
      const cookie = (response.headers['set-cookie'] as unknown as string[])[0];
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
    });
  });

  describe('the session guard', () => {
    it('refuses a protected route without a session', async () => {
      const me = await helpdesk.get('/auth/me');
      const signOut = await helpdesk.post('/auth/sign-out');

      expect(me.status).toBe(401);
      expect(me.body.code).toBe('not_signed_in');
      expect(signOut.status).toBe(401);
    });

    it('lets health through without one', async () => {
      const response = await helpdesk.get('/health');

      expect(response.status).toBe(200);
    });
  });

  describe('cross-site requests', () => {
    const server = () => request(helpdesk.app.getHttpServer());

    it('refuses a state-changing request without the request header', async () => {
      const response = await server().post('/api/v1/auth/sign-in').send({
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });
      const wrongValue = await server()
        .post('/api/v1/auth/sign-out')
        .set('Cookie', agent.cookie)
        .set('X-Helpdesk-Request', 'yes');

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('request_refused');
      expect(wrongValue.status).toBe(403);
      // The sign-out did not happen.
      expect((await helpdesk.get('/auth/me', agent.cookie)).status).toBe(200);
    });

    it('refuses one from another origin, and takes one from the web app', async () => {
      const foreign = await helpdesk
        .post('/auth/sign-out', {}, agent.cookie)
        .set('Origin', 'https://evil.example');
      const own = await helpdesk
        .post('/auth/sign-out', {}, agent.cookie)
        .set('Origin', WEB_ORIGIN);

      expect(foreign.status).toBe(403);
      expect(own.status).toBe(204);
    });

    it('refuses any origin when none is set, as in development', async () => {
      await helpdesk.close();
      helpdesk = await startHelpdesk({ HELPDESK_WEB_ORIGIN: '' });

      const response = await helpdesk
        .post('/auth/sign-in', { organization: 'a', email: 'b', password: 'c' })
        .set('Origin', 'http://localhost:5173');

      expect(response.status).toBe(403);
    });

    it('lets a read through without the header', async () => {
      const response = await server()
        .get('/api/v1/auth/me')
        .set('Cookie', agent.cookie);

      expect(response.status).toBe(200);
    });
  });

  describe('throttling', () => {
    it(`refuses the routes before a session after ${AUTH_THROTTLE_LIMIT} requests a minute from one address`, async () => {
      await helpdesk.close();
      helpdesk = await startHelpdesk();
      const statuses: number[] = [];
      for (let i = 0; i <= AUTH_THROTTLE_LIMIT; i++) {
        statuses.push((await helpdesk.post('/auth/second-factor', {})).status);
      }

      expect(
        statuses.slice(0, AUTH_THROTTLE_LIMIT).every((s) => s === 400),
      ).toBe(true);
      expect(statuses[AUTH_THROTTLE_LIMIT]).toBe(429);
    });

    it('does not throttle a signed-in agent', async () => {
      const statuses = new Set<number>();
      for (let i = 0; i <= AUTH_THROTTLE_LIMIT; i++) {
        statuses.add((await helpdesk.get('/auth/me', agent.cookie)).status);
      }

      expect([...statuses]).toEqual([200]);
    });
  });

  describe('headers', () => {
    it('sets the security headers and does not name the framework', async () => {
      const response = await helpdesk.get('/health');

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['strict-transport-security']).toBeDefined();
      expect(response.headers['content-security-policy']).toBeDefined();
      expect(response.headers['x-powered-by']).toBeUndefined();
    });
  });
});
