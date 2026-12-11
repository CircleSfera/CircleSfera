import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenHash } from '../auth/tokens.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import {
  CliError,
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
