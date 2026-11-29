import { generateSync } from 'otplib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type EnrolledAgent,
  type Helpdesk,
  startHelpdesk,
  useClock,
} from '../testing/helpdesk-app.js';
import { CHALLENGE_MS, LOCK_AFTER_FAILURES } from './auth.service.js';
import { passwords } from './passwords.js';
import { newToken, tokenHash } from './tokens.js';
import { totp } from './totp.js';

const BURST = 10;

/**
 * Holds every call of a read until `count` of them are waiting, then lets
 * them all go: each request has read the agent before any of them writes,
 * the window a lockout read from that row would miss.
 */
function holdUntil<T extends object, K extends keyof T>(
  target: T,
  method: K,
  count: number,
) {
  const original = target[method] as (...args: unknown[]) => Promise<unknown>;
  let waiting = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => {
    release = resolve;
  });
  return vi.spyOn(target, method as never).mockImplementation((async (
    ...args: unknown[]
  ) => {
    const result = await original(...args);
    waiting += 1;
    if (waiting === count) release();
    await all;
    return result;
  }) as never);
}

describe('the lockout, with requests sent side by side', () => {
  let helpdesk: Helpdesk;
  let clock: ReturnType<typeof useClock>;
  let agent: EnrolledAgent;

  beforeEach(async () => {
    clock = useClock();
    helpdesk = await startHelpdesk();
    await helpdesk.organization('acme');
    agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
    clock.advance(30_000);
  });

  afterEach(async () => {
    await helpdesk.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const row = () => helpdesk.prisma.rows('helpdeskAgent')[0];

  it(`checks at most ${LOCK_AFTER_FAILURES} of a burst of wrong passwords, and locks`, async () => {
    const hash = row().passwordHash;
    const compare = vi.spyOn(passwords, 'matches');
    holdUntil(helpdesk.prisma.helpdeskAgent, 'findUnique', BURST);

    const answers = await Promise.all(
      Array.from({ length: BURST }, (_, i) =>
        helpdesk.post('/auth/sign-in', {
          organization: 'acme',
          email: agent.email,
          password: `wrong password ${i}`,
        }),
      ),
    );

    for (const answer of answers) expect(answer.status).toBe(401);
    const checked = compare.mock.calls.filter(([h]) => h === hash);
    expect(checked).toHaveLength(LOCK_AFTER_FAILURES);
    expect(row().lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    vi.restoreAllMocks();
    const right = await helpdesk.post('/auth/sign-in', {
      organization: 'acme',
      email: agent.email,
      password: agent.password,
    });
    expect(right.status).toBe(401);
  });

  it(`checks at most ${LOCK_AFTER_FAILURES} codes of a burst over many challenges`, async () => {
    // As many challenges as an attacker with the password could open.
    const tokens = Array.from({ length: BURST }, () => newToken());
    for (const token of tokens) {
      await helpdesk.prisma.helpdeskSignInChallenge.create({
        data: {
          agentId: row().id,
          tokenHash: tokenHash(token),
          kind: 'SECOND_FACTOR',
          expiresAt: new Date(Date.now() + CHALLENGE_MS),
        },
      });
    }
    const right = generateSync({ secret: agent.secret });
    const wrong = right === '000000' ? '111111' : '000000';
    const check = vi.spyOn(totp, 'timeStep');
    holdUntil(helpdesk.prisma.helpdeskSignInChallenge, 'findUnique', BURST);

    const answers = await Promise.all(
      tokens.map((challenge) =>
        helpdesk.post('/auth/second-factor', { challenge, code: wrong }),
      ),
    );

    for (const answer of answers) expect(answer.status).toBe(401);
    expect(check).toHaveBeenCalledTimes(LOCK_AFTER_FAILURES);
    expect(row().lockedUntil?.getTime()).toBeGreaterThan(Date.now());
  });

  it('locks an agent whose count is past the limit, without checking', async () => {
    // A count left over, as after a crash between counting and locking.
    row().failedSignIns = LOCK_AFTER_FAILURES;
    const compare = vi.spyOn(passwords, 'matches');

    const response = await helpdesk.post('/auth/sign-in', {
      organization: 'acme',
      email: agent.email,
      password: agent.password,
    });

    expect(response.status).toBe(401);
    expect(compare.mock.calls.map(([h]) => h)).not.toContain(
      row().passwordHash,
    );
    expect(row().lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    // Counting starts again once the lock ends.
    expect(row().failedSignIns).toBe(0);
    const kinds = helpdesk.prisma
      .rows('helpdeskAgentAuthEvent')
      .map((event) => event.kind);
    expect(kinds.filter((kind) => kind === 'LOCKED')).toHaveLength(1);
  });

  it('gives a right password its count back', async () => {
    await helpdesk.post('/auth/sign-in', {
      organization: 'acme',
      email: agent.email,
      password: 'not the password',
    });

    await helpdesk.passwordStep(agent);

    expect(row().failedSignIns).toBe(1);
  });

  it('opens no session when the agent is locked between the check and the write', async () => {
    const challenge = await helpdesk.passwordStep(agent);
    // The lock lands after the code was checked: the write that finishes the
    // sign-in finds the agent locked.
    vi.spyOn(helpdesk.prisma.helpdeskAgent, 'updateMany').mockResolvedValueOnce(
      { count: 0 },
    );

    const response = await helpdesk.post('/auth/second-factor', {
      challenge,
      recoveryCode: agent.recoveryCodes[0],
    });

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('invalid_challenge');
    expect(helpdesk.prisma.rows('helpdeskAgentSession')).toHaveLength(1);
    // Rolled back: the recovery code is still unused.
    expect(
      helpdesk.prisma
        .rows('helpdeskRecoveryCode')
        .filter((code) => code.usedAt !== null),
    ).toHaveLength(0);
  });

  it('counts nothing on the agent when the challenge has no attempt left', async () => {
    const challenge = await helpdesk.passwordStep(agent);
    // Another request took the last attempt after this one read the challenge.
    vi.spyOn(
      helpdesk.prisma.helpdeskSignInChallenge,
      'updateManyAndReturn',
    ).mockResolvedValueOnce([]);

    const response = await helpdesk.post('/auth/second-factor', {
      challenge,
      code: generateSync({ secret: agent.secret }),
    });

    expect(response.status).toBe(401);
    expect(response.body.code).toBe('invalid_challenge');
    expect(row().failedSignIns).toBe(0);
  });
});
