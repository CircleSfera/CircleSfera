import { HttpException } from '@nestjs/common';
import { firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Helpdesk,
  PASSWORD,
  startHelpdesk,
  useClock,
} from '../testing/helpdesk-app.js';
import {
  type Pacer,
  REFUSAL_FLOOR_MS,
  RefusalFloorInterceptor,
  realPacer,
} from './refusal-floor.js';

describe('the floor under refused sign-in answers', () => {
  let helpdesk: Helpdesk;

  beforeEach(async () => {
    useClock();
    helpdesk = await startHelpdesk();
    await helpdesk.organization('acme');
  });

  afterEach(async () => {
    await helpdesk.close();
    vi.useRealTimers();
  });

  it('makes an unknown organization, an unknown email, a wrong password and a locked agent all wait for it', async () => {
    await helpdesk.enrolledAgent('acme', 'ada@example.com');
    await helpdesk.enrolledAgent('acme', 'lock@example.com');
    helpdesk.prisma.rows('helpdeskAgent')[1].lockedUntil = new Date(
      Date.now() + 60_000,
    );
    helpdesk.pacer.waits.length = 0;

    for (const body of [
      { organization: 'nope', email: 'ada@example.com', password: PASSWORD },
      { organization: 'acme', email: 'nobody@example.com', password: PASSWORD },
      {
        organization: 'acme',
        email: 'ada@example.com',
        password: 'wrong one!',
      },
      { organization: 'acme', email: 'lock@example.com', password: PASSWORD },
    ]) {
      const response = await helpdesk.post('/auth/sign-in', body);
      expect(response.status).toBe(401);
    }

    // The fake clock does not move by itself: each waited the whole floor.
    expect(helpdesk.pacer.waits).toEqual([
      REFUSAL_FLOOR_MS,
      REFUSAL_FLOOR_MS,
      REFUSAL_FLOOR_MS,
      REFUSAL_FLOOR_MS,
    ]);
  });

  it('holds refused second factors and invitations too, and lets successes through', async () => {
    const agent = await helpdesk.enrolledAgent('acme', 'ada@example.com');
    expect(helpdesk.pacer.waits).toEqual([]);

    await helpdesk.post('/auth/second-factor', {
      challenge: 'none',
      code: '123456',
    });
    await helpdesk.post('/auth/accept-invitation', {
      token: 'none',
      password: PASSWORD,
    });
    await helpdesk.post('/auth/enroll', { challenge: 'none', code: '1' });
    await helpdesk.passwordStep(agent);

    expect(helpdesk.pacer.waits).toEqual([
      REFUSAL_FLOOR_MS,
      REFUSAL_FLOOR_MS,
      REFUSAL_FLOOR_MS,
    ]);
  });
});

describe('the refusal floor interceptor', () => {
  function pacerAt(times: number[]) {
    const waits: number[] = [];
    const pacer: Pacer = {
      now: () => times.shift() as number,
      sleep: async (ms) => {
        waits.push(ms);
      },
    };
    return { pacer, waits };
  }

  const refuse = () => ({
    handle: () => throwError(() => new HttpException('no', 401)),
  });

  it('waits what is left of the floor, measured from the start of the handler', async () => {
    const { pacer, waits } = pacerAt([1_000, 1_200]);

    await expect(
      firstValueFrom(
        new RefusalFloorInterceptor(pacer).intercept(
          {} as never,
          refuse() as never,
        ),
      ),
    ).rejects.toThrow('no');

    expect(waits).toEqual([REFUSAL_FLOOR_MS - 200]);
  });

  it('does not wait once the floor has passed', async () => {
    const { pacer, waits } = pacerAt([0, REFUSAL_FLOOR_MS + 50]);

    await expect(
      firstValueFrom(
        new RefusalFloorInterceptor(pacer).intercept(
          {} as never,
          refuse() as never,
        ),
      ),
    ).rejects.toThrow('no');

    expect(waits).toEqual([0]);
  });

  it('does not hold an answer that is not a refusal', async () => {
    const { pacer, waits } = pacerAt([0]);

    const value = await firstValueFrom(
      new RefusalFloorInterceptor(pacer).intercept(
        {} as never,
        {
          handle: () => of('ok'),
        } as never,
      ),
    );

    expect(value).toBe('ok');
    expect(waits).toEqual([]);
  });

  it('really waits outside the tests', async () => {
    const start = realPacer.now();

    await realPacer.sleep(20);

    expect(realPacer.now() - start).toBeGreaterThanOrEqual(15);
  });
});
