import { parseArgs } from 'node:util';
import type { HelpdeskAgentRole, Prisma } from '@prisma/client';
import { looksLikeEmail, normalizeEmail } from '../auth/agent-email.js';
import { recordAuthEvent } from '../auth/auth-events.js';
import { newToken, tokenHash } from '../auth/tokens.js';

/** How long an invitation can be accepted. */
export const INVITATION_MS = 24 * 60 * 60 * 1000;

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const ROLES: readonly HelpdeskAgentRole[] = ['ADMIN', 'AGENT'];

/** What the operator did wrong; its message is printed as it is. */
export class CliError extends Error {}

type Db = Prisma.TransactionClient & {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
};

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export const USAGE = [
  'Usage:',
  '  organization:create --slug <slug> --name <name>',
  '  agent:invite --organization <slug> --email <email> --name <name> --role ADMIN|AGENT',
].join('\n');

/** Creates the organization a Help Desk serves. */
export async function createOrganization(
  db: Db,
  input: { slug: string; name: string },
): Promise<{ id: string }> {
  if (!SLUG.test(input.slug)) {
    throw new CliError(
      'A slug has lower-case letters, digits and dashes, up to 64.',
    );
  }
  const existing = await db.helpdeskOrganization.findUnique({
    where: { slug: input.slug },
  });
  if (existing !== null) {
    throw new CliError(`An organization "${input.slug}" already exists.`);
  }
  return db.helpdeskOrganization.create({
    data: { slug: input.slug, name: input.name, locales: [] },
    select: { id: true },
  });
}

/**
 * Creates an agent and an invitation. The token is returned once, for the
 * operator to hand over; only its SHA-256 is kept. No email is sent.
 */
export async function inviteAgent(
  db: Db,
  input: { organization: string; email: string; name: string; role: string },
): Promise<{ agentId: string; token: string; expiresAt: Date }> {
  const email = normalizeEmail(input.email);
  if (!looksLikeEmail(email)) {
    throw new CliError('That is not an email.');
  }
  const role = ROLES.find((candidate) => candidate === input.role);
  if (role === undefined) {
    throw new CliError('The role is ADMIN or AGENT.');
  }
  const organization = await db.helpdeskOrganization.findUnique({
    where: { slug: input.organization },
  });
  if (organization === null) {
    throw new CliError(`There is no organization "${input.organization}".`);
  }
  const existing = await db.helpdeskAgent.findUnique({
    where: {
      organizationId_email: { organizationId: organization.id, email },
    },
  });
  if (existing !== null) {
    throw new CliError(`${email} is already an agent of this organization.`);
  }
  const token = newToken();
  const expiresAt = new Date(Date.now() + INVITATION_MS);
  const agentId = await db.$transaction(async (tx) => {
    const agent = await tx.helpdeskAgent.create({
      data: { organizationId: organization.id, email, name: input.name, role },
    });
    await tx.helpdeskAgentInvitation.create({
      data: { agentId: agent.id, tokenHash: tokenHash(token), expiresAt },
    });
    await recordAuthEvent(tx, organization.id, agent.id, 'AGENT_INVITED');
    return agent.id;
  });
  return { agentId, token, expiresAt };
}

function required(values: Record<string, string | undefined>, name: string) {
  const value = values[name]?.trim();
  if (!value) throw new CliError(`--${name} is required.\n${USAGE}`);
  return value;
}

/** Runs one command; returns the exit code. */
export async function runCli(
  argv: string[],
  db: Db,
  output: Output,
): Promise<number> {
  try {
    const { positionals, values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        slug: { type: 'string' },
        name: { type: 'string' },
        organization: { type: 'string' },
        email: { type: 'string' },
        role: { type: 'string' },
      },
    });
    const [command] = positionals;
    if (command === 'organization:create') {
      await createOrganization(db, {
        slug: required(values, 'slug'),
        name: required(values, 'name'),
      });
      output.out(`Organization "${values.slug}" created.`);
      return 0;
    }
    if (command === 'agent:invite') {
      const invited = await inviteAgent(db, {
        organization: required(values, 'organization'),
        email: required(values, 'email'),
        name: required(values, 'name'),
        role: required(values, 'role'),
      });
      output.out(
        [
          `Agent invited. Hand over this invitation token; it is shown once and can be used until ${invited.expiresAt.toISOString()}:`,
          '',
          `  ${invited.token}`,
          '',
          'It is accepted with POST /api/v1/auth/accept-invitation.',
          'Hand it to the agent directly: never paste it into a chat, a ticket or an email.',
        ].join('\n'),
      );
      return 0;
    }
    throw new CliError(USAGE);
  } catch (error) {
    // parseArgs refuses unknown or malformed flags with a TypeError.
    if (error instanceof CliError || error instanceof TypeError) {
      output.err(error.message);
      return 1;
    }
    throw error;
  }
}
