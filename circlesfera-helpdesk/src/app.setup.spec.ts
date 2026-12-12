import { Controller, Get, Module, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureApp } from './app.setup.js';
import { AUTH_THROTTLE_LIMIT } from './auth/auth.module.js';
import { type Helpdesk, startHelpdesk } from './testing/helpdesk-app.js';

@Controller('ip')
class IpController {
  @Get()
  ip(@Req() req: Request) {
    return { ip: req.ip };
  }
}

@Module({ controllers: [IpController] })
class IpModule {}

/** The address Express gives a request, behind configureApp. */
async function ipSeen(forwardedFor: string) {
  const moduleRef = await Test.createTestingModule({
    imports: [IpModule],
  }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  try {
    const response = await request(app.getHttpServer())
      .get('/api/v1/ip')
      .set('X-Forwarded-For', forwardedFor);
    return response.body.ip as string;
  } finally {
    await app.close();
  }
}

describe('the address of a request', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is the socket address, X-Forwarded-For ignored, by default', async () => {
    const ip = await ipSeen('203.0.113.7');

    expect(ip).not.toBe('203.0.113.7');
    expect(ip).toMatch(/127\.0\.0\.1|::1/);
  });

  it('follows X-Forwarded-For by as many hops as HELPDESK_TRUST_PROXY says', async () => {
    vi.stubEnv('HELPDESK_TRUST_PROXY', '1');
    expect(await ipSeen('198.51.100.1, 203.0.113.7')).toBe('203.0.113.7');

    vi.stubEnv('HELPDESK_TRUST_PROXY', '2');
    expect(await ipSeen('198.51.100.1, 203.0.113.7')).toBe('198.51.100.1');
  });
});

describe('the throttle behind a proxy', () => {
  let helpdesk: Helpdesk;

  afterEach(async () => {
    await helpdesk.close();
  });

  async function statuses(forwardedFor: (i: number) => string) {
    const seen: number[] = [];
    for (let i = 0; i <= AUTH_THROTTLE_LIMIT; i++) {
      const response = await helpdesk
        .post('/auth/second-factor', {})
        .set('X-Forwarded-For', forwardedFor(i));
      seen.push(response.status);
    }
    return seen;
  }

  it('cannot be dodged with a forged X-Forwarded-For when no proxy is trusted', async () => {
    helpdesk = await startHelpdesk();

    const seen = await statuses((i) => `203.0.113.${i}`);

    expect(seen.at(-1)).toBe(429);
  });

  it('counts each client apart behind a trusted proxy', async () => {
    helpdesk = await startHelpdesk({ HELPDESK_TRUST_PROXY: '1' });

    const apart = await statuses((i) => `203.0.113.${i}`);

    expect(apart).not.toContain(429);
    await helpdesk.close();
    helpdesk = await startHelpdesk({ HELPDESK_TRUST_PROXY: '1' });
    const one = await statuses(() => '203.0.113.9');
    expect(one.at(-1)).toBe(429);
  });
});
