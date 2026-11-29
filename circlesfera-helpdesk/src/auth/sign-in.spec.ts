import { generateSync } from 'otplib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Helpdesk,
  PASSWORD,
  secretOf,
  startHelpdesk,
  useClock,
} from '../testing/helpdesk-app.js';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { CHALLENGE_MS, LOCK_MS } from './auth.service.js';
import { passwords } from './passwords.js';
import { openSecret } from './secret-box.js';

const MINUTE = 60_000;

describe('the agents sign-in: invitation, enrolment and password', () => {
  let helpdesk: Helpdesk;
  let clock: ReturnType<typeof useClock>;

  beforeEach(async () => {
    clock = useClock();
    helpdesk = await startHelpdesk();
    await helpdesk.organization('acme');
  });

  afterEach(async () => {
    await helpdesk.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('accepting an invitation', () => {
    it('sets the password and goes on to enrolling, with an otpauth URI', async () => {
      const { token } = await helpdesk.invite('acme', 'Ada@Example.com');

      const response = await helpdesk.post('/auth/accept-invitation', {
        token,
        password: PASSWORD,
      });

      expect(response.status).toBe(200);
      expect(response.body.step).toBe('enroll');
      expect(typeof response.body.challenge).toBe('string');
      const uri = new URL(response.body.otpauthUri);
      expect(uri.protocol).toBe('otpauth:');
      expect(uri.searchParams.get('issuer')).toBe('Org acme Help Desk');
      // The email is kept lower-case.
      expect(decodeURIComponent(uri.pathname)).toContain('ada@example.com');
      const [agent] = helpdesk.prisma.rows('helpdeskAgent');
      expect(agent.email).toBe('ada@example.com');
      expect(agent.passwordHash).toMatch(/^\$argon2id\$/);
      // No session before the second factor.
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('keeps only the hash of the invitation token', async () => {
      const { token } = await helpdesk.invite('acme', 'ada@example.com');

      const [invitation] = helpdesk.prisma.rows('helpdeskAgentInvitation');
      expect(JSON.stringify(invitation)).not.toContain(token);
    });

    it.each([
      ['eleven characters', 'a'.repeat(11)],
      ['129 characters', 'a'.repeat(129)],
    ])('refuses a password of %s', async (_label, password) => {
      const { token } = await helpdesk.invite('acme', 'ada@example.com');

      const response = await helpdesk.post('/auth/accept-invitation', {
        token,
        password,
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('password_not_accepted');
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].passwordHash).toBeNull();
    });

    it('accepts 12 and 128 characters, counted as characters', async () => {
      const first = await helpdesk.invite('acme', 'ada@example.com');
      const second = await helpdesk.invite('acme', 'bob@example.com');

      const twelve = await helpdesk.post('/auth/accept-invitation', {
        token: first.token,
        password: '🔑'.repeat(12),
      });
      const longest = await helpdesk.post('/auth/accept-invitation', {
        token: second.token,
        password: 'b'.repeat(128),
      });

      expect(twelve.status).toBe(200);
      expect(longest.status).toBe(200);
    });

    it('works once', async () => {
      const { token } = await helpdesk.invite('acme', 'ada@example.com');
      await helpdesk.post('/auth/accept-invitation', {
        token,
        password: PASSWORD,
      });

      const again = await helpdesk.post('/auth/accept-invitation', {
        token,
        password: 'another long password',
      });

      expect(again.status).toBe(401);
      expect(again.body.code).toBe('invalid_invitation');
    });

    it('refuses an unknown token, an expired one and a disabled agent alike', async () => {
      const expired = await helpdesk.invite('acme', 'ada@example.com');
      const disabled = await helpdesk.invite('acme', 'bob@example.com');
      helpdesk.prisma.rows('helpdeskAgent')[1].disabledAt = new Date();
      clock.advance(24 * 60 * MINUTE);

      const answers = await Promise.all(
        ['no-such-token', expired.token, disabled.token].map((token) =>
          helpdesk.post('/auth/accept-invitation', {
            token,
            password: PASSWORD,
          }),
        ),
      );

      for (const answer of answers) {
        expect(answer.status).toBe(401);
        expect(answer.body).toEqual(answers[0].body);
      }
      expect(answers[0].body.code).toBe('invalid_invitation');
    });

    it('is still good just before 24 hours', async () => {
      const { token } = await helpdesk.invite('acme', 'ada@example.com');
      clock.advance(24 * 60 * MINUTE - 1);

      const response = await helpdesk.post('/auth/accept-invitation', {
        token,
        password: PASSWORD,
      });

      expect(response.status).toBe(200);
    });

    it('is taken once when two acceptances race', async () => {
      const { token } = await helpdesk.invite('acme', 'ada@example.com');
      // The other acceptance wrote first, between the read and the write.
      vi.spyOn(
        helpdesk.prisma.helpdeskAgentInvitation,
        'updateMany',
      ).mockResolvedValueOnce({ count: 0 });

      const response = await helpdesk.post('/auth/accept-invitation', {
        token,
        password: PASSWORD,
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_invitation');
      // Nothing of this acceptance is kept.
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].passwordHash).toBeNull();
    });

    it('asks for a token and a password', async () => {
      const response = await helpdesk.post('/auth/accept-invitation', {
        token: 'x',
      });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('invalid_request');
    });
  });

  describe('enrolling the second factor', () => {
    async function enrolStep() {
      const { token } = await helpdesk.invite('acme', 'ada@example.com');
      const response = await helpdesk.post('/auth/accept-invitation', {
        token,
        password: PASSWORD,
      });
      return {
        challenge: response.body.challenge as string,
        secret: secretOf(response.body.otpauthUri),
      };
    }

    it('turns it on with a right code, gives ten recovery codes once and a session', async () => {
      const { challenge, secret } = await enrolStep();

      const response = await helpdesk.post('/auth/enroll', {
        challenge,
        code: generateSync({ secret }),
      });

      expect(response.status).toBe(200);
      const codes: string[] = response.body.recoveryCodes;
      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      for (const code of codes)
        expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
      const cookie = (response.headers['set-cookie'] as unknown as string[])[0];
      expect(cookie).toMatch(/^helpdesk_session=[\w-]{43};/);
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
      // Tests run as NODE_ENV=test: no Secure, so it works over plain HTTP.
      expect(cookie).not.toContain('Secure');
      const me = await helpdesk.get('/auth/me', cookie.split(';')[0]);
      expect(me.status).toBe(200);
      expect(me.body).toEqual({
        agent: {
          id: expect.any(String),
          email: 'ada@example.com',
          name: 'Ada Agent',
          role: 'AGENT',
        },
        organization: { slug: 'acme', name: 'Org acme' },
      });
    });

    it('keeps the TOTP secret encrypted, and the recovery codes and session hashed', async () => {
      const { challenge, secret } = await enrolStep();
      const response = await helpdesk.post('/auth/enroll', {
        challenge,
        code: generateSync({ secret }),
      });

      const [agent] = helpdesk.prisma.rows('helpdeskAgent');
      expect(agent.totpEnabledAt).toBeInstanceOf(Date);
      expect(agent.totpSecret).not.toContain(secret);
      const config = helpdesk.app.get<AuthConfig>(AUTH_CONFIG);
      expect(openSecret(config.totpKey, agent.totpSecret)).toBe(secret);
      const stored = JSON.stringify(helpdesk.prisma.tables);
      for (const code of response.body.recoveryCodes) {
        expect(stored).not.toContain(code);
        expect(stored).not.toContain(code.replace('-', ''));
      }
      const token = (response.headers['set-cookie'] as unknown as string[])[0]
        .split(';')[0]
        .split('=')[1];
      expect(stored).not.toContain(token);
    });

    it('refuses a wrong code and counts it, and the challenge stays usable', async () => {
      const { challenge, secret } = await enrolStep();

      const wrong = await helpdesk.post('/auth/enroll', {
        challenge,
        code: '000000' === generateSync({ secret }) ? '111111' : '000000',
      });
      const notDigits = await helpdesk.post('/auth/enroll', {
        challenge,
        code: 'abcdef',
      });
      const right = await helpdesk.post('/auth/enroll', {
        challenge,
        code: generateSync({ secret }),
      });

      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe('invalid_code');
      expect(notDigits.body.code).toBe('invalid_code');
      expect(right.status).toBe(200);
      // A whole sign-in starts the count again.
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].failedSignIns).toBe(0);
    });

    it('is not on until it is enrolled: signing in again asks to enrol', async () => {
      await enrolStep();

      const response = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: 'ada@example.com',
        password: PASSWORD,
      });

      expect(response.body.step).toBe('enroll');
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].totpSecret).toBeNull();
    });

    it('lets only one of two enrolments started side by side win', async () => {
      const first = await enrolStep();
      const again = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: 'ada@example.com',
        password: PASSWORD,
      });
      await helpdesk.post('/auth/enroll', {
        challenge: first.challenge,
        code: generateSync({ secret: first.secret }),
      });

      const second = await helpdesk.post('/auth/enroll', {
        challenge: again.body.challenge,
        code: generateSync({ secret: secretOf(again.body.otpauthUri) }),
      });

      expect(second.status).toBe(401);
      expect(second.body.code).toBe('invalid_challenge');
      // The first secret stays, with its ten codes and no others.
      const config = helpdesk.app.get<AuthConfig>(AUTH_CONFIG);
      const [agent] = helpdesk.prisma.rows('helpdeskAgent');
      expect(openSecret(config.totpKey, agent.totpSecret)).toBe(first.secret);
      expect(helpdesk.prisma.rows('helpdeskRecoveryCode')).toHaveLength(10);
    });

    it('refuses an enrolment challenge without its secret', async () => {
      const { challenge, secret } = await enrolStep();
      helpdesk.prisma.rows('helpdeskSignInChallenge')[0].totpSecret = null;

      const response = await helpdesk.post('/auth/enroll', {
        challenge,
        code: generateSync({ secret }),
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_challenge');
    });
  });

  describe('the password step', () => {
    it('asks a enrolled agent for the second factor, with no session yet', async () => {
      const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');

      const response = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: 'ADA@example.com ',
        password: agent.password,
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        step: 'second_factor',
        challenge: expect.any(String),
      });
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('gives the same answer for an unknown organization, an unknown email, a wrong password, a pending, a disabled and a locked agent', async () => {
      await helpdesk.enrolledAgent('acme', 'ada@example.com');
      await helpdesk.enrolledAgent('acme', 'dis@example.com');
      await helpdesk.enrolledAgent('acme', 'lock@example.com');
      await helpdesk.invite('acme', 'pending@example.com');
      const agents = helpdesk.prisma.rows('helpdeskAgent');
      agents[1].disabledAt = new Date();
      agents[2].lockedUntil = new Date(Date.now() + MINUTE);

      const attempts = [
        { organization: 'nope', email: 'ada@example.com', password: PASSWORD },
        {
          organization: 'acme',
          email: 'nobody@example.com',
          password: PASSWORD,
        },
        {
          organization: 'acme',
          email: 'ada@example.com',
          password: 'wrong password!',
        },
        {
          organization: 'acme',
          email: 'pending@example.com',
          password: PASSWORD,
        },
        { organization: 'acme', email: 'dis@example.com', password: PASSWORD },
        { organization: 'acme', email: 'lock@example.com', password: PASSWORD },
      ];
      const answers = [];
      for (const body of attempts) {
        answers.push(await helpdesk.post('/auth/sign-in', body));
      }

      for (const answer of answers) {
        expect(answer.status).toBe(401);
        expect(answer.body).toEqual({
          statusCode: 401,
          code: 'invalid_credentials',
          message: 'The organization, email or password is not right.',
        });
      }
      // A refusal for a disabled or a locked agent is not counted.
      expect(agents[1].failedSignIns).toBe(0);
      expect(agents[2].failedSignIns).toBe(0);
    });

    it('compares against a dummy hash when there is nobody to sign in, so it takes as long', async () => {
      await helpdesk.invite('acme', 'pending@example.com');
      const dummy = await passwords.dummyHash();
      const compare = vi.spyOn(passwords, 'matches');

      for (const body of [
        { organization: 'nope', email: 'a@example.com', password: PASSWORD },
        { organization: 'acme', email: 'a@example.com', password: PASSWORD },
        {
          organization: 'acme',
          email: 'pending@example.com',
          password: PASSWORD,
        },
      ]) {
        await helpdesk.post('/auth/sign-in', body);
      }

      expect(compare).toHaveBeenCalledTimes(3);
      for (const [hash] of compare.mock.calls) expect(hash).toBe(dummy);
    });

    it('records a failure for a known organization, without the email, and nothing for an unknown one', async () => {
      await helpdesk.invite('acme', 'pending@example.com');

      await helpdesk.post('/auth/sign-in', {
        organization: 'nope',
        email: 'a@example.com',
        password: PASSWORD,
      });
      await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: 'a@example.com',
        password: PASSWORD,
      });
      await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: 'pending@example.com',
        password: PASSWORD,
      });

      const events = helpdesk.prisma
        .rows('helpdeskAgentAuthEvent')
        .filter((event) => event.kind === 'SIGN_IN_FAILED');
      const agentId = helpdesk.prisma.rows('helpdeskAgent')[0].id;
      expect(events.map((event) => event.agentId)).toEqual([null, agentId]);
      // What happened, to whom, when: not what was typed.
      const written = JSON.stringify(events);
      expect(written).not.toContain('a@example.com');
      expect(written).not.toContain(PASSWORD);
    });

    it('asks for every field, as strings of a bounded length', async () => {
      const bodies = [
        { email: 'a@example.com', password: PASSWORD },
        { organization: 'acme', email: 7, password: PASSWORD },
        { organization: 'acme', email: '', password: PASSWORD },
        {
          organization: 'acme',
          email: 'a@example.com',
          password: 'p'.repeat(513),
        },
      ];
      for (const body of bodies) {
        const response = await helpdesk.post('/auth/sign-in', body);
        expect(response.status).toBe(400);
        expect(response.body.code).toBe('invalid_request');
      }
    });
  });

  describe('locking', () => {
    const wrong = {
      organization: 'acme',
      email: 'ada@example.com',
      password: 'not the password',
    };

    it('locks the agent for 15 minutes after 5 wrong passwords, even for the right one', async () => {
      const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
      for (let i = 0; i < 5; i++) await helpdesk.post('/auth/sign-in', wrong);

      const locked = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });
      clock.advance(LOCK_MS - 1);
      const stillLocked = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });
      clock.advance(1);
      const unlocked = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });

      expect(locked.status).toBe(401);
      expect(locked.body.code).toBe('invalid_credentials');
      expect(stillLocked.status).toBe(401);
      expect(unlocked.status).toBe(200);
      expect(unlocked.body.step).toBe('second_factor');
      const kinds = helpdesk.prisma
        .rows('helpdeskAgentAuthEvent')
        .map((event) => event.kind);
      expect(kinds.filter((kind) => kind === 'LOCKED')).toHaveLength(1);
    });

    it('does not lock after 4', async () => {
      const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
      for (let i = 0; i < 4; i++) await helpdesk.post('/auth/sign-in', wrong);

      const response = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });

      expect(response.status).toBe(200);
    });

    it('counts wrong second-factor codes with wrong passwords', async () => {
      const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
      clock.advance(MINUTE);
      for (let i = 0; i < 2; i++) await helpdesk.post('/auth/sign-in', wrong);
      const challenge = await helpdesk.passwordStep(agent);
      for (let i = 0; i < 3; i++) {
        await helpdesk.post('/auth/second-factor', {
          challenge,
          code: '12345',
        });
      }

      // The right code no longer helps: the agent is locked.
      const right = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: generateSync({ secret: agent.secret }),
      });
      const password = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });

      expect(right.status).toBe(401);
      expect(right.body.code).toBe('invalid_challenge');
      expect(password.status).toBe(401);
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].lockedUntil).toEqual(
        new Date(Date.now() + LOCK_MS),
      );
    });

    it('starts the count again after a whole sign-in', async () => {
      const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
      for (let i = 0; i < 4; i++) await helpdesk.post('/auth/sign-in', wrong);
      clock.advance(MINUTE);
      const challenge = await helpdesk.passwordStep(agent);
      await helpdesk.post('/auth/second-factor', {
        challenge,
        code: generateSync({ secret: agent.secret }),
      });

      await helpdesk.post('/auth/sign-in', wrong);
      const response = await helpdesk.post('/auth/sign-in', {
        organization: 'acme',
        email: agent.email,
        password: agent.password,
      });

      expect(response.status).toBe(200);
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].failedSignIns).toBe(1);
    });
  });

  describe('organizations', () => {
    it('signs an agent in to its own organization only', async () => {
      await helpdesk.organization('globex');
      const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');

      const elsewhere = await helpdesk.post('/auth/sign-in', {
        organization: 'globex',
        email: agent.email,
        password: agent.password,
      });

      expect(elsewhere.status).toBe(401);
      expect(elsewhere.body.code).toBe('invalid_credentials');
    });

    it('keeps two agents with one email in two organizations apart', async () => {
      await helpdesk.organization('globex');
      const acme = await helpdesk.enrolledAgent('acme', 'ada@example.com');
      const globex = await helpdesk.enrolledAgent(
        'globex',
        'ada@example.com',
        'the globex password',
      );

      const crossed = await helpdesk.post('/auth/sign-in', {
        organization: 'globex',
        email: 'ada@example.com',
        password: acme.password,
      });
      const acmeMe = await helpdesk.get('/auth/me', acme.cookie);
      const globexMe = await helpdesk.get('/auth/me', globex.cookie);

      expect(crossed.status).toBe(401);
      expect(acmeMe.body.organization.slug).toBe('acme');
      expect(globexMe.body.organization.slug).toBe('globex');
      expect(acmeMe.body.agent.id).not.toBe(globexMe.body.agent.id);
      // The wrong password counted on the globex agent, not on acme's.
      const [acmeAgent, globexAgent] = helpdesk.prisma.rows('helpdeskAgent');
      expect(acmeAgent.failedSignIns).toBe(0);
      expect(globexAgent.failedSignIns).toBe(1);
    });

    it('keeps every sign-in record with its organization', async () => {
      const orgId = helpdesk.prisma.rows('helpdeskOrganization')[0].id;
      await helpdesk.enrolledAgent('acme', 'ada@example.com');

      const agent = helpdesk.prisma.rows('helpdeskAgent')[0];
      expect(agent.organizationId).toBe(orgId);
      for (const model of [
        'helpdeskAgentSession',
        'helpdeskSignInChallenge',
        'helpdeskRecoveryCode',
        'helpdeskAgentInvitation',
      ] as const) {
        for (const row of helpdesk.prisma.rows(model)) {
          expect(row.agentId).toBe(agent.id);
        }
      }
      for (const event of helpdesk.prisma.rows('helpdeskAgentAuthEvent')) {
        expect(event.organizationId).toBe(orgId);
      }
    });
  });

  it('expires the step after the password after 5 minutes', async () => {
    const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
    clock.advance(MINUTE);
    const challenge = await helpdesk.passwordStep(agent);
    clock.advance(CHALLENGE_MS);

    const response = await helpdesk.post('/auth/second-factor', {
      challenge,
      code: generateSync({ secret: agent.secret }),
    });

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('invalid_challenge');
  });
});
