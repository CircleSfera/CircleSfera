import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { generateSync } from 'otplib';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { createOrganization, inviteAgent } from '../cli/commands.js';
import { helpdeskDatabaseUrl } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  FakePacer,
  newAuthKey,
  PASSWORD,
  secretOf,
} from '../testing/helpdesk-app.js';
import { CHALLENGE_MS, LOCK_AFTER_FAILURES } from './auth.service.js';
import { passwords } from './passwords.js';
import { PACER } from './refusal-floor.js';
import { newToken, tokenHash } from './tokens.js';
import { totp } from './totp.js';

/**
 * The lockout against a real PostgreSQL, where requests run side by side for
 * real: the guarded UPDATE ... RETURNING that counts each attempt is what
 * keeps a burst to five checks. Run with `npm run test:db` against a migrated
 * database for tests (CI: after the drift check, on its Postgres).
 */
const BURST = 10;

describe('the lockout on PostgreSQL', () => {
  let prisma: PrismaService;
  let app: INestApplication;
  let agentId: string;
  let slug: string;
  let email: string;
  let secret: string;

  const post = (path: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('X-Helpdesk-Request', '1')
      .send(body);

  beforeEach(async () => {
    vi.stubEnv('HELPDESK_AUTH_KEY', newAuthKey());
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
    prisma = new PrismaService(helpdeskDatabaseUrl());
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(PACER)
      .useValue(new FakePacer())
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.init();

    slug = `race-${randomUUID().slice(0, 8)}`;
    email = `${slug}@example.com`;
    await createOrganization(prisma, { slug, name: 'Race' });
    const invited = await inviteAgent(prisma, {
      organization: slug,
      email,
      name: 'Race',
      role: 'AGENT',
    });
    agentId = invited.agentId;
    const accepted = await post('/auth/accept-invitation', {
      token: invited.token,
      password: PASSWORD,
    });
    secret = secretOf(accepted.body.otpauthUri);
    const enrolled = await post('/auth/enroll', {
      challenge: accepted.body.challenge,
      code: generateSync({ secret }),
    });
    expect(enrolled.status).toBe(200);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await app.close();
  });

  it(`checks at most ${LOCK_AFTER_FAILURES} of a burst of wrong passwords`, async () => {
    const { passwordHash } = await prisma.helpdeskAgent.findUniqueOrThrow({
      where: { id: agentId },
    });
    const compare = vi.spyOn(passwords, 'matches');

    const answers = await Promise.all(
      Array.from({ length: BURST }, (_, i) =>
        post('/auth/sign-in', {
          organization: slug,
          email,
          password: `wrong password ${i}`,
        }),
      ),
    );

    for (const answer of answers) expect(answer.status).toBe(401);
    const checked = compare.mock.calls.filter(([h]) => h === passwordHash);
    expect(checked.length).toBeLessThanOrEqual(LOCK_AFTER_FAILURES);
    const agent = await prisma.helpdeskAgent.findUniqueOrThrow({
      where: { id: agentId },
    });
    expect(agent.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
  });

  it(`checks at most ${LOCK_AFTER_FAILURES} codes of a burst over many challenges`, async () => {
    const tokens = Array.from({ length: BURST }, () => newToken());
    await prisma.helpdeskSignInChallenge.createMany({
      data: tokens.map((token) => ({
        agentId,
        tokenHash: tokenHash(token),
        kind: 'SECOND_FACTOR' as const,
        expiresAt: new Date(Date.now() + CHALLENGE_MS),
      })),
    });
    const right = generateSync({ secret });
    const wrong = right === '000000' ? '111111' : '000000';
    const check = vi.spyOn(totp, 'timeStep');

    const answers = await Promise.all(
      tokens.map((challenge) =>
        post('/auth/second-factor', { challenge, code: wrong }),
      ),
    );

    for (const answer of answers) expect(answer.status).toBe(401);
    expect(check.mock.calls.length).toBeLessThanOrEqual(LOCK_AFTER_FAILURES);
    const agent = await prisma.helpdeskAgent.findUniqueOrThrow({
      where: { id: agentId },
    });
    expect(agent.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
  });
});
