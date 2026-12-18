import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSecret } from '../auth/secret-box.js';
import { tokenHash } from '../auth/tokens.js';
import { loadHostConfig } from '../host/host.config.js';
import { PREVIOUS_SECRET_MS } from '../host/host-endpoint.js';
import { MAX_SIGNATURES } from '../host/host-signature.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import { newAuthKey, useClock } from '../testing/helpdesk-app.js';
import {
  CliError,
  clearOrganizationHost,
  createOrganization,
  INVITATION_MS,
  inviteAgent,
  runCli,
  USAGE,
} from './commands.js';

type Db = Parameters<typeof runCli>[1];

describe("the operator's commands", () => {
  let prisma: FakePrisma;
  let db: Db;
  let out: string[];
  let err: string[];
  const output = {
    out: (line: string) => out.push(line),
    err: (line: string) => err.push(line),
  };

  beforeEach(() => {
    prisma = new FakePrisma();
    db = prisma as unknown as Db;
    out = [];
    err = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('organization:create', () => {
    it('creates an organization', async () => {
      const code = await runCli(
        [
          'organization:create',
          '--slug',
          'circlesfera',
          '--name',
          'CircleSfera',
        ],
        db,
        output,
      );

      expect(code).toBe(0);
      expect(out).toEqual(['Organization "circlesfera" created.']);
      expect(prisma.rows('helpdeskOrganization')).toEqual([
        expect.objectContaining({ slug: 'circlesfera', name: 'CircleSfera' }),
      ]);
    });

    it('refuses a slug taken already, or malformed', async () => {
      await createOrganization(db, { slug: 'acme', name: 'Acme' });

      await expect(
        createOrganization(db, { slug: 'acme', name: 'Acme again' }),
      ).rejects.toThrow('An organization "acme" already exists.');
      for (const slug of ['Acme', '-acme', 'acme-', 'a b', 'a'.repeat(65)]) {
        await expect(
          createOrganization(db, { slug, name: 'x' }),
        ).rejects.toThrow(CliError);
      }
      expect(prisma.rows('helpdeskOrganization')).toHaveLength(1);
    });

    it('asks for every flag', async () => {
      const code = await runCli(
        ['organization:create', '--slug', 'acme', '--name', '  '],
        db,
        output,
      );

      expect(code).toBe(1);
      expect(err[0]).toContain('--name is required.');
    });
  });

  describe('agent:invite', () => {
    beforeEach(async () => {
      await createOrganization(db, { slug: 'acme', name: 'Acme' });
    });

    it('creates the agent and an invitation, and prints the token once', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));

      const code = await runCli(
        [
          'agent:invite',
          '--organization',
          'acme',
          '--email',
          ' Ada@Example.COM ',
          '--name',
          'Ada',
          '--role',
          'ADMIN',
        ],
        db,
        output,
      );

      expect(code).toBe(0);
      expect(out).toHaveLength(1);
      const token = out[0].split('\n')[2].trim();
      expect(token).toMatch(/^[\w-]{43}$/);
      expect(out[0]).toContain('2026-11-29T10:00:00.000Z');
      const [agent] = prisma.rows('helpdeskAgent');
      expect(agent).toMatchObject({
        email: 'ada@example.com',
        name: 'Ada',
        role: 'ADMIN',
        passwordHash: null,
        organizationId: prisma.rows('helpdeskOrganization')[0].id,
      });
      const [invitation] = prisma.rows('helpdeskAgentInvitation');
      expect(invitation.tokenHash).toBe(tokenHash(token));
      expect(invitation.agentId).toBe(agent.id);
      expect(invitation.expiresAt).toEqual(
        new Date(Date.now() + INVITATION_MS),
      );
      expect(JSON.stringify(prisma.tables)).not.toContain(token);
      expect(prisma.rows('helpdeskAgentAuthEvent')).toEqual([
        expect.objectContaining({ kind: 'AGENT_INVITED', agentId: agent.id }),
      ]);
    });

    it.each([
      [{ email: 'not-an-email' }, 'That is not an email.'],
      [{ role: 'OWNER' }, 'The role is ADMIN or AGENT.'],
      [{ organization: 'nope' }, 'There is no organization "nope".'],
    ])('refuses %o', async (change, message) => {
      await expect(
        inviteAgent(db, {
          organization: 'acme',
          email: 'ada@example.com',
          name: 'Ada',
          role: 'AGENT',
          ...change,
        }),
      ).rejects.toThrow(message);
      expect(prisma.rows('helpdeskAgent')).toHaveLength(0);
    });

    it('refuses an agent the organization has already, whatever the case', async () => {
      const input = {
        organization: 'acme',
        email: 'ada@example.com',
        name: 'Ada',
        role: 'AGENT',
      };
      await inviteAgent(db, input);

      await expect(
        inviteAgent(db, { ...input, email: 'ADA@example.com' }),
      ).rejects.toThrow(
        'ada@example.com is already an agent of this organization.',
      );
    });

    it('invites the same email to another organization', async () => {
      await createOrganization(db, { slug: 'globex', name: 'Globex' });
      const input = { email: 'ada@example.com', name: 'Ada', role: 'AGENT' };

      await inviteAgent(db, { ...input, organization: 'acme' });
      await inviteAgent(db, { ...input, organization: 'globex' });

      expect(prisma.rows('helpdeskAgent')).toHaveLength(2);
    });

    it('prints the error and exits with 1, printing no token', async () => {
      const code = await runCli(
        [
          'agent:invite',
          '--organization',
          'acme',
          '--email',
          'ada@example.com',
        ],
        db,
        output,
      );

      expect(code).toBe(1);
      expect(err[0]).toContain('--name is required.');
      expect(out).toEqual([]);
    });
  });

  describe('organization:host', () => {
    const hostKey = newAuthKey();
    const env = { NODE_ENV: 'test', HELPDESK_HOST_SECRETS_KEY: hostKey };
    const signingKey = loadHostConfig(env).signingSecretKey;

    const host = (args: string[], withEnv: NodeJS.ProcessEnv = env) =>
      runCli(
        ['organization:host', '--organization', 'acme', ...args],
        db,
        output,
        withEnv,
      );
    const acme = () => prisma.rows('helpdeskOrganization')[0];
    const printedSecret = (line: string) => line.split('\n')[2].trim();
    const previousSecrets = () =>
      (acme().hostSigningSecretsPrevious as string[]).map((sealed) =>
        openSecret(signingKey, sealed),
      );

    beforeEach(async () => {
      await createOrganization(db, { slug: 'acme', name: 'Acme' });
    });

    it('keeps the URL and a new secret, sealed, and prints the secret once', async () => {
      const code = await host(['--url', 'https://acme.example.com/helpdesk/']);

      expect(code).toBe(0);
      expect(out).toHaveLength(1);
      expect(out[0]).toContain(
        'The host of "acme" is https://acme.example.com/helpdesk.',
      );
      const secret = printedSecret(out[0]);
      expect(secret).toMatch(/^[\w-]{43}$/);
      expect(acme().hostBaseUrl).toBe('https://acme.example.com/helpdesk');
      expect(openSecret(signingKey, acme().hostSigningSecret)).toBe(secret);
      // Only the sealed form is kept.
      expect(JSON.stringify(prisma.tables)).not.toContain(secret);
      // A first secret replaces none.
      expect(acme()).toMatchObject({
        hostSigningSecretsPrevious: [],
        hostSigningSecretPreviousUntil: null,
      });
      expect(out[0]).not.toContain('still sign');
    });

    it('makes a new secret every time it runs, and keeps the one it replaces for 24 hours at the same origin', async () => {
      const clock = useClock(new Date('2026-12-18T10:00:00Z'));
      await host(['--url', 'https://acme.example.com']);
      clock.advance(60_000);
      // Another path at the same origin is the same host.
      await host(['--url', 'https://acme.example.com/v2']);

      const [first, second] = out.map(printedSecret);
      expect(first).not.toBe(second);
      expect(acme().hostBaseUrl).toBe('https://acme.example.com/v2');
      expect(openSecret(signingKey, acme().hostSigningSecret)).toBe(second);
      expect(previousSecrets()).toEqual([first]);
      expect(acme().hostSigningSecretPreviousUntil).toEqual(
        new Date('2026-12-19T10:01:00Z'),
      );
      expect(PREVIOUS_SECRET_MS).toBe(24 * 60 * 60 * 1000);
      expect(out[1]).toContain(
        'The secret the host has now still signs until 2026-12-19T10:01:00.000Z',
      );
      expect(out[1]).not.toContain('another origin');
      expect(JSON.stringify(prisma.tables)).not.toContain(first);
    });

    it('run again within the window, keeps every secret printed since it opened, newest first, until the same time', async () => {
      const clock = useClock(new Date('2026-12-18T10:00:00Z'));
      await host(['--url', 'https://acme.example.com']);
      await host(['--url', 'https://acme.example.com']);
      clock.advance(2 * 60 * 60 * 1000);
      await host(['--url', 'https://acme.example.com']);

      // A, then B, then C: the host may hold A or B.
      const [a, b, c] = out.map(printedSecret);
      expect(openSecret(signingKey, acme().hostSigningSecret)).toBe(c);
      expect(previousSecrets()).toEqual([b, a]);
      expect(acme().hostSigningSecretPreviousUntil).toEqual(
        new Date('2026-12-19T10:00:00Z'),
      );
      expect(out[2]).toContain(
        '2 earlier secrets still sign until 2026-12-19T10:00:00.000Z',
      );
      expect(JSON.stringify(prisma.tables)).not.toContain(b);
    });

    it(`refuses a run that would pass ${MAX_SIGNATURES} signatures a call, and changes nothing`, async () => {
      useClock(new Date('2026-12-18T10:00:00Z'));
      for (let run = 0; run < MAX_SIGNATURES; run += 1) {
        expect(await host(['--url', 'https://acme.example.com'])).toBe(0);
      }
      const before = structuredClone(acme());

      const code = await host(['--url', 'https://acme.example.com']);

      expect(code).toBe(1);
      expect(err).toEqual([
        'Calls already carry 4 signatures, the most a call takes: the current secret and 3 earlier ones, which sign until 2026-12-19T10:00:00.000Z. Wait until then, or use --clear. Nothing was changed.',
      ]);
      expect(out).toHaveLength(MAX_SIGNATURES);
      expect(acme()).toEqual(before);
    });

    it('run again after the window, drops every earlier secret and keeps only the one it replaces, for a new 24 hours', async () => {
      const clock = useClock(new Date('2026-12-18T10:00:00Z'));
      await host(['--url', 'https://acme.example.com']);
      await host(['--url', 'https://acme.example.com']);
      await host(['--url', 'https://acme.example.com']);
      clock.advance(PREVIOUS_SECRET_MS);
      await host(['--url', 'https://acme.example.com']);

      const [, , third, fourth] = out.map(printedSecret);
      expect(openSecret(signingKey, acme().hostSigningSecret)).toBe(fourth);
      expect(previousSecrets()).toEqual([third]);
      expect(acme().hostSigningSecretPreviousUntil).toEqual(
        new Date('2026-12-20T10:00:00Z'),
      );
    });

    it.each([
      ['another host name', 'https://other.example.com'],
      ['another port', 'https://acme.example.com:8443'],
    ])(
      'moved to %s, keeps no previous secret: the new host never gets a signature made with the old one',
      async (_label, url) => {
        useClock(new Date('2026-12-18T10:00:00Z'));
        await host(['--url', 'https://acme.example.com']);
        await host(['--url', 'https://acme.example.com']);
        await host(['--url', 'https://acme.example.com']);

        await host(['--url', url]);

        expect(acme()).toMatchObject({
          hostSigningSecretsPrevious: [],
          hostSigningSecretPreviousUntil: null,
        });
        expect(openSecret(signingKey, acme().hostSigningSecret)).toBe(
          printedSecret(out[3]),
        );
        expect(out[3]).toContain(
          'The host is at another origin now: calls are signed with the new secret only',
        );
        expect(out[3]).not.toContain('still sign');
      },
    );

    it('treats a kept URL it cannot read as another origin', async () => {
      await host(['--url', 'https://acme.example.com']);
      acme().hostBaseUrl = null;

      await host(['--url', 'https://acme.example.com']);

      expect(acme().hostSigningSecretsPrevious).toEqual([]);
      expect(out[1]).toContain('another origin');
    });

    it('clears the URL and every secret, without needing the key', async () => {
      await host(['--url', 'https://acme.example.com']);
      await host(['--url', 'https://acme.example.com']);

      const code = await host(['--clear'], {});

      expect(code).toBe(0);
      expect(out[2]).toBe(
        'The host of "acme" is cleared: the Help Desk no longer calls it.',
      );
      expect(acme()).toMatchObject({
        hostBaseUrl: null,
        hostSigningSecret: null,
        hostSigningSecretsPrevious: [],
        hostSigningSecretPreviousUntil: null,
      });
    });

    it.each([
      'http://acme.example.com',
      'https://acme.example.com/helpdesk?token=1',
      'https://acme.example.com/helpdesk#x',
      'https://user:pass@acme.example.com',
      'acme.example.com',
      'https://api.localhost',
      'https://10.0.0.5',
      'https://169.254.169.254',
      'https://[::ffff:192.168.0.1]',
      'https://[fd00::1]',
    ])('refuses %s, keeping nothing and printing no secret', async (url) => {
      const code = await host(['--url', url]);

      expect(code).toBe(1);
      expect(err[0]).toContain('The host URL is https://');
      expect(out).toEqual([]);
      expect(acme().hostBaseUrl).toBeNull();
      expect(acme().hostSigningSecret).toBeNull();
    });

    it('takes plain HTTP to localhost in development and test only', async () => {
      const production = { ...env, NODE_ENV: 'production' };

      expect(await host(['--url', 'http://localhost:4000'], production)).toBe(
        1,
      );
      expect(acme().hostBaseUrl).toBeNull();
      expect(await host(['--url', 'http://localhost:4000'])).toBe(0);
      expect(acme().hostBaseUrl).toBe('http://localhost:4000');
    });

    it.each([
      [{}, 'HELPDESK_HOST_SECRETS_KEY is not defined'],
      [
        { HELPDESK_HOST_SECRETS_KEY: 'too-short' },
        'HELPDESK_HOST_SECRETS_KEY must be 32 random bytes in base64',
      ],
    ])(
      'refuses to set a host without a good key (%o)',
      async (withEnv, message) => {
        const code = await host(['--url', 'https://acme.example.com'], withEnv);

        expect(code).toBe(1);
        expect(err).toEqual([message]);
        expect(out).toEqual([]);
        expect(acme().hostSigningSecret).toBeNull();
      },
    );

    it('refuses an organization it does not have', async () => {
      const code = await runCli(
        [
          'organization:host',
          '--organization',
          'nope',
          '--url',
          'https://acme.example.com',
        ],
        db,
        output,
        env,
      );

      expect(code).toBe(1);
      expect(err).toEqual(['There is no organization "nope".']);
      expect(out).toEqual([]);
    });

    it('refuses an organization it does not have, when clearing too', async () => {
      await expect(
        clearOrganizationHost(db, { organization: 'nope' }),
      ).rejects.toThrow('There is no organization "nope".');
    });

    it('asks for --url or --clear, and not both', async () => {
      expect(await host([])).toBe(1);
      expect(await host(['--url', 'https://acme.example.com', '--clear'])).toBe(
        1,
      );

      expect(err[0]).toContain('--url is required.');
      expect(err[1]).toContain('Give --url or --clear, not both.');
      expect(acme().hostBaseUrl).toBeNull();
    });

    it('is in the usage', () => {
      expect(USAGE).toContain(
        'organization:host --organization <slug> --url <base url>',
      );
      expect(USAGE).toContain(
        'organization:host --organization <slug> --clear',
      );
    });
  });

  it('shows the usage for an unknown command or flag', async () => {
    expect(await runCli([], db, output)).toBe(1);
    expect(await runCli(['agent:delete'], db, output)).toBe(1);
    expect(await runCli(['agent:invite', '--force'], db, output)).toBe(1);

    expect(err[0]).toBe(USAGE);
    expect(err[1]).toBe(USAGE);
    expect(err[2]).toContain("Unknown option '--force'");
  });

  it('lets an unexpected error through', async () => {
    vi.spyOn(prisma.helpdeskOrganization, 'findUnique').mockRejectedValueOnce(
      new Error('connection lost'),
    );

    await expect(
      runCli(
        ['organization:create', '--slug', 'acme', '--name', 'Acme'],
        db,
        output,
      ),
    ).rejects.toThrow('connection lost');
  });
});
