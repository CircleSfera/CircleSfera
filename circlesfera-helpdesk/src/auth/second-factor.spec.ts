import { generateSync } from 'otplib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type EnrolledAgent,
  type Helpdesk,
  startHelpdesk,
  useClock,
} from '../testing/helpdesk-app.js';
import { CHALLENGE_MAX_ATTEMPTS } from './auth.service.js';

const STEP = 30_000;

describe('the second factor', () => {
  let helpdesk: Helpdesk;
  let clock: ReturnType<typeof useClock>;
  let agent: EnrolledAgent;

  beforeEach(async () => {
    clock = useClock();
    helpdesk = await startHelpdesk();
    await helpdesk.organization('acme');
    agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
    // The enrolment took this time step's code.
    clock.advance(STEP);
  });

  afterEach(async () => {
    await helpdesk.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const code = () => generateSync({ secret: agent.secret });

  describe('with a TOTP code', () => {
    it('signs the agent in', async () => {
      const challenge = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(204);
      const cookie = (response.headers['set-cookie'] as unknown as string[])[0];
      const me = await helpdesk.get('/auth/me', cookie.split(';')[0]);
      expect(me.status).toBe(200);
      expect(me.body.agent.email).toBe('ada@example.com');
    });

    it('takes a code once: the same code is refused in its own window', async () => {
      const first = await helpdesk.passwordStep(agent);
      const used = code();
      await helpdesk.post('/auth/second-factor', {
        challenge: first,
        code: used,
      });
      const second = await helpdesk.passwordStep(agent);

      const replay = await helpdesk.post('/auth/second-factor', {
        challenge: second,
        code: used,
      });
      clock.advance(STEP);
      const next = await helpdesk.post('/auth/second-factor', {
        challenge: second,
        code: code(),
      });

      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('invalid_code');
      expect(next.status).toBe(204);
    });

    it('refuses the code the enrolment took', async () => {
      clock.advance(-STEP);
      const challenge = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_code');
    });

    it('refuses an earlier code still inside the tolerance once a later one was taken', async () => {
      const earlier = code();
      clock.advance(STEP);
      const challenge = await helpdesk.passwordStep(agent);
      await helpdesk.post('/auth/second-factor', { challenge, code: code() });
      const again = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge: again,
        code: earlier,
      });

      expect(response.status).toBe(401);
    });

    it('takes a code when none was taken before', async () => {
      helpdesk.prisma.rows('helpdeskAgent')[0].totpLastTimeStep = null;
      const challenge = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(204);
    });

    it('takes the same code once when it is sent twice at once', async () => {
      const challenge = await helpdesk.passwordStep(agent);
      // The other request took this time step between the check and the write.
      vi.spyOn(
        helpdesk.prisma.helpdeskAgent,
        'updateMany',
      ).mockResolvedValueOnce({ count: 0 });

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_code');
      expect(helpdesk.prisma.rows('helpdeskAgentSession')).toHaveLength(1);
    });

    it('refuses an agent whose second factor has no secret', async () => {
      helpdesk.prisma.rows('helpdeskAgent')[0].totpSecret = null;
      const challenge = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_challenge');
    });
  });

  describe('with a recovery code', () => {
    it('signs the agent in once per code, written in any case and without the dash', async () => {
      const [recovery] = agent.recoveryCodes;
      const first = await helpdesk.passwordStep(agent);

      const used = await helpdesk.post('/auth/second-factor', {
        challenge: first,
        recoveryCode: recovery.toUpperCase().replace('-', ' '),
      });
      const second = await helpdesk.passwordStep(agent);
      const again = await helpdesk.post('/auth/second-factor', {
        challenge: second,
        recoveryCode: recovery,
      });
      const another = await helpdesk.post('/auth/second-factor', {
        challenge: second,
        recoveryCode: agent.recoveryCodes[1],
      });

      expect(used.status).toBe(204);
      expect(again.status).toBe(401);
      expect(again.body.code).toBe('invalid_code');
      expect(another.status).toBe(204);
      const kinds = helpdesk.prisma
        .rows('helpdeskAgentAuthEvent')
        .map((event) => event.kind);
      expect(
        kinds.filter((kind) => kind === 'RECOVERY_CODE_USED'),
      ).toHaveLength(2);
    });

    it('refuses a code that is not one of the agent', async () => {
      const challenge = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        recoveryCode: 'aaaaa-aaaaa',
      });

      expect(response.status).toBe(401);
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].failedSignIns).toBe(1);
    });

    it("does not take another agent's code", async () => {
      const other = await helpdesk.enrolledAgent('acme', 'bob@example.com');
      const challenge = await helpdesk.passwordStep(agent);

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        recoveryCode: other.recoveryCodes[0],
      });

      expect(response.status).toBe(401);
    });

    it('takes a code once when it is sent twice at once', async () => {
      const challenge = await helpdesk.passwordStep(agent);
      vi.spyOn(
        helpdesk.prisma.helpdeskRecoveryCode,
        'updateMany',
      ).mockResolvedValueOnce({ count: 0 });

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        recoveryCode: agent.recoveryCodes[0],
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_code');
    });
  });

  describe('the challenge', () => {
    it('is used once', async () => {
      const challenge = await helpdesk.passwordStep(agent);
      await helpdesk.post('/auth/second-factor', { challenge, code: code() });
      clock.advance(STEP);

      const again = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(again.status).toBe(401);
      expect(again.body.code).toBe('invalid_challenge');
    });

    it('is used once when two requests race', async () => {
      const challenge = await helpdesk.passwordStep(agent);
      vi.spyOn(
        helpdesk.prisma.helpdeskSignInChallenge,
        'updateMany',
      ).mockResolvedValueOnce({ count: 0 });

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_challenge');
      // Rolled back: the code was not taken.
      expect(helpdesk.prisma.rows('helpdeskAgent')[0].totpLastTimeStep).toBe(
        Math.floor((Date.now() - STEP) / STEP),
      );
    });

    it(`ends after ${CHALLENGE_MAX_ATTEMPTS} wrong codes`, async () => {
      const challenge = await helpdesk.passwordStep(agent);
      helpdesk.prisma.rows('helpdeskSignInChallenge').at(-1)!.attempts =
        CHALLENGE_MAX_ATTEMPTS;

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('invalid_challenge');
    });

    it('counts each wrong code on the challenge', async () => {
      const challenge = await helpdesk.passwordStep(agent);
      await helpdesk.post('/auth/second-factor', {
        challenge,
        code: '000000x',
      });

      expect(
        helpdesk.prisma.rows('helpdeskSignInChallenge').at(-1)!.attempts,
      ).toBe(1);
    });

    it('is refused when unknown, or of the other kind', async () => {
      const challenge = await helpdesk.passwordStep(agent);

      const unknown = await helpdesk.post('/auth/second-factor', {
        challenge: 'not-a-challenge',
        code: code(),
      });
      const wrongKind = await helpdesk.post('/auth/enroll', {
        challenge,
        code: code(),
      });

      expect(unknown.body.code).toBe('invalid_challenge');
      expect(wrongKind.body.code).toBe('invalid_challenge');
    });

    it('stops working once the agent is disabled', async () => {
      const challenge = await helpdesk.passwordStep(agent);
      helpdesk.prisma.rows('helpdeskAgent')[0].disabledAt = new Date();

      const response = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
      });

      expect(response.body.code).toBe('invalid_challenge');
    });

    it('takes a code or a recovery code, exactly one', async () => {
      const challenge = await helpdesk.passwordStep(agent);

      const both = await helpdesk.post('/auth/second-factor', {
        challenge,
        code: code(),
        recoveryCode: agent.recoveryCodes[0],
      });
      const neither = await helpdesk.post('/auth/second-factor', { challenge });

      expect(both.status).toBe(400);
      expect(neither.status).toBe(400);
    });
  });
});
