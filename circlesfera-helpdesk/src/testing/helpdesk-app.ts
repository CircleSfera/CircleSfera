import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { generateSync } from 'otplib';
import request from 'supertest';
import { vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { PACER, type Pacer } from '../auth/refusal-floor.js';
import { createOrganization, inviteAgent } from '../cli/commands.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from './fake-prisma.js';

/** A fresh key, as an operator would make one: 32 random bytes in base64. */
export function newAuthKey(): string {
  return randomBytes(32).toString('base64');
}

export const WEB_ORIGIN = 'https://helpdesk.example.test';
export const PASSWORD = 'correct horse battery';

/**
 * The refusal floor's clock, for tests: time moves only when the floor
 * waits, and every wait is kept. No test sleeps for real.
 */
export class FakePacer implements Pacer {
  time = 0;
  readonly waits: number[] = [];

  now(): number {
    return this.time;
  }

  async sleep(ms: number): Promise<void> {
    this.waits.push(ms);
    this.time += ms;
  }
}

/**
 * The whole app as it starts, with the database in memory and a key of its
 * own. Each call is a fresh app: its own data and its own throttle counts.
 */
export async function startHelpdesk(env: Record<string, string> = {}) {
  vi.stubEnv('HELPDESK_AUTH_KEY', newAuthKey());
  vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
  vi.stubEnv('HELPDESK_WEB_ORIGIN', WEB_ORIGIN);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const prisma = new FakePrisma();
  const pacer = new FakePacer();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(PACER)
    .useValue(pacer)
    .compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  return new Helpdesk(app, prisma, pacer);
}

export interface EnrolledAgent {
  organization: string;
  email: string;
  password: string;
  secret: string;
  recoveryCodes: string[];
  cookie: string;
}

/** The secret of an otpauth:// URI. */
export function secretOf(otpauthUri: string): string {
  return new URL(otpauthUri).searchParams.get('secret') as string;
}

/** The session cookie a response sets, as a Cookie header sends it back. */
export function sessionCookieOf(response: request.Response): string {
  const header = response.headers['set-cookie'] as unknown as string[];
  const cookie = header.find((c) => c.startsWith('helpdesk_session='));
  return (cookie as string).split(';')[0];
}

export class Helpdesk {
  constructor(
    readonly app: INestApplication,
    readonly prisma: FakePrisma,
    readonly pacer: FakePacer,
  ) {}

  close(): Promise<void> {
    vi.unstubAllEnvs();
    return this.app.close();
  }

  get(path: string, cookie?: string) {
    const call = request(this.app.getHttpServer()).get(`/api/v1${path}`);
    return cookie ? call.set('Cookie', cookie) : call;
  }

  /** A POST as the agent web app sends it: with the request header. */
  post(path: string, body: object = {}, cookie?: string) {
    const call = request(this.app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('X-Helpdesk-Request', '1')
      .send(body);
    return cookie ? call.set('Cookie', cookie) : call;
  }

  async organization(slug: string, name = `Org ${slug}`): Promise<string> {
    const db = this.prisma as unknown as Parameters<
      typeof createOrganization
    >[0];
    return (await createOrganization(db, { slug, name })).id;
  }

  /** An agent invited by the operator's command; returns the token. */
  async invite(organization: string, email: string, role = 'AGENT') {
    const db = this.prisma as unknown as Parameters<typeof inviteAgent>[0];
    return inviteAgent(db, { organization, email, name: 'Ada Agent', role });
  }

  /** Invited, password set, second factor enrolled, signed in. */
  async enrolledAgent(
    organization: string,
    email: string,
    password = PASSWORD,
  ): Promise<EnrolledAgent> {
    const { token } = await this.invite(organization, email);
    const accepted = await this.post('/auth/accept-invitation', {
      token,
      password,
    });
    const secret = secretOf(accepted.body.otpauthUri);
    const enrolled = await this.post('/auth/enroll', {
      challenge: accepted.body.challenge,
      code: generateSync({ secret }),
    });
    return {
      organization,
      email,
      password,
      secret,
      recoveryCodes: enrolled.body.recoveryCodes,
      cookie: sessionCookieOf(enrolled),
    };
  }

  /** The password step; returns the challenge. */
  async passwordStep(agent: EnrolledAgent): Promise<string> {
    const response = await this.post('/auth/sign-in', {
      organization: agent.organization,
      email: agent.email,
      password: agent.password,
    });
    return response.body.challenge;
  }
}

/** Moves the clock; only Date is faked, so I/O and native code run as ever. */
export function useClock(start = new Date('2026-11-28T10:00:00Z')) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(start);
  return {
    advance(ms: number) {
      vi.setSystemTime(new Date(Date.now() + ms));
    },
  };
}
