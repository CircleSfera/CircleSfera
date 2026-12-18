import { parseArgs } from 'node:util';
import type { HelpdeskAgentRole, Prisma } from '@prisma/client';
import { looksLikeEmail, normalizeEmail } from '../auth/agent-email.js';
import { recordAuthEvent } from '../auth/auth-events.js';
import { sealSecret } from '../auth/secret-box.js';
import { newToken, tokenHash } from '../auth/tokens.js';
import { type HostConfig, loadHostConfig } from '../host/host.config.js';
import {
  hostBaseUrlOf,
  newHostSigningSecret,
  PREVIOUS_SECRET_MS,
} from '../host/host-endpoint.js';
import { MAX_SIGNATURES } from '../host/host-signature.js';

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
  '  organization:host --organization <slug> --url <base url>',
  '  organization:host --organization <slug> --clear',
].join('\n');

async function organizationOf(db: Db, slug: string) {
  const organization = await db.helpdeskOrganization.findUnique({
    where: { slug },
  });
  if (organization === null) {
    throw new CliError(`There is no organization "${slug}".`);
  }
  return organization;
}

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
  const organization = await organizationOf(db, input.organization);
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

/**
 * Sets where the organization's host is called, with a new signing secret.
 * The secret is returned once, for the operator to set at the host; only its
 * sealed form is kept.
 *
 * Run again for the same origin, the secret it replaces is kept as a
 * previous one: calls carry a signature with each until `previousUntil`, so
 * the host can move to the new secret without a cut-off. Run again while
 * that window is open, the secret it replaces joins the previous ones and
 * the window does not move: any secret printed since it opened may be the
 * one the host has, so each still signs until it closes. A call carries
 * MAX_SIGNATURES at most: a run that would pass it is refused, and nothing
 * is changed. Moved to another origin, no previous secret is kept: the old
 * host is no longer called, and the new one must never receive a signature
 * made with an old secret.
 */
export async function setOrganizationHost(
  db: Db,
  config: HostConfig,
  input: { organization: string; url: string },
): Promise<{
  baseUrl: string;
  secret: string;
  /** How many earlier secrets still sign, until `previousUntil`. */
  previousCount: number;
  previousUntil: Date | null;
  movedOrigin: boolean;
}> {
  const baseUrl = hostBaseUrlOf(input.url, config.allowLocalHttp);
  if (baseUrl === null) {
    throw new CliError(
      'The host URL is https:// with a public host name and an optional path, and no query, fragment or credentials. A host on this machine or a private network is refused (localhost only in development and test).',
    );
  }
  const organization = await organizationOf(db, input.organization);
  const now = Date.now();
  const current = organization.hostSigningSecret;
  // A kept URL it cannot read counts as another origin.
  const sameOrigin =
    URL.parse(organization.hostBaseUrl ?? '')?.origin ===
    new URL(baseUrl).origin;
  // Newest first, as the calls are signed.
  let previous: string[] = [];
  let previousUntil: Date | null = null;
  if (current !== null && sameOrigin) {
    const openUntil = organization.hostSigningSecretPreviousUntil;
    if (
      organization.hostSigningSecretsPrevious.length > 0 &&
      openUntil !== null &&
      openUntil.getTime() > now
    ) {
      previous = [current, ...organization.hostSigningSecretsPrevious];
      previousUntil = openUntil;
    } else {
      previous = [current];
      previousUntil = new Date(now + PREVIOUS_SECRET_MS);
    }
    if (previous.length + 1 > MAX_SIGNATURES) {
      throw new CliError(
        `Calls already carry ${MAX_SIGNATURES} signatures, the most a call takes: the current secret and ${previous.length - 1} earlier ones, which sign until ${previousUntil.toISOString()}. Wait until then, or use --clear. Nothing was changed.`,
      );
    }
  }
  const secret = newHostSigningSecret();
  await db.helpdeskOrganization.update({
    where: { id: organization.id },
    data: {
      hostBaseUrl: baseUrl,
      hostSigningSecret: sealSecret(config.signingSecretKey, secret),
      hostSigningSecretsPrevious: previous,
      hostSigningSecretPreviousUntil: previousUntil,
    },
  });
  return {
    baseUrl,
    secret,
    previousCount: previous.length,
    previousUntil,
    movedOrigin: current !== null && !sameOrigin,
  };
}

/** Removes the organization's host: the Help Desk no longer calls it. */
export async function clearOrganizationHost(
  db: Db,
  input: { organization: string },
): Promise<void> {
  const organization = await organizationOf(db, input.organization);
  await db.helpdeskOrganization.update({
    where: { id: organization.id },
    data: {
      hostBaseUrl: null,
      hostSigningSecret: null,
      hostSigningSecretsPrevious: [],
      hostSigningSecretPreviousUntil: null,
    },
  });
}

/** The host settings, or the reason they cannot be read, for the operator. */
function hostConfigOf(env: NodeJS.ProcessEnv): HostConfig {
  try {
    return loadHostConfig(env);
  } catch (error) {
    throw new CliError((error as Error).message);
  }
}

function required(
  values: Record<string, string | boolean | undefined>,
  name: string,
) {
  const raw = values[name];
  const value = typeof raw === 'string' ? raw.trim() : undefined;
  if (!value) throw new CliError(`--${name} is required.\n${USAGE}`);
  return value;
}

/** Runs one command; returns the exit code. */
export async function runCli(
  argv: string[],
  db: Db,
  output: Output,
  env: NodeJS.ProcessEnv = process.env,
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
        url: { type: 'string' },
        clear: { type: 'boolean' },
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
    if (command === 'organization:host') {
      const organization = required(values, 'organization');
      if (values.clear) {
        if (values.url !== undefined) {
          throw new CliError(`Give --url or --clear, not both.\n${USAGE}`);
        }
        await clearOrganizationHost(db, { organization });
        output.out(
          `The host of "${organization}" is cleared: the Help Desk no longer calls it.`,
        );
        return 0;
      }
      const url = required(values, 'url');
      const host = await setOrganizationHost(db, hostConfigOf(env), {
        organization,
        url,
      });
      output.out(
        [
          `The host of "${organization}" is ${host.baseUrl}. Set this signing secret at the host; it is shown once:`,
          '',
          `  ${host.secret}`,
          '',
          'Every call to the host is signed with it (X-Helpdesk-Signature). Running this command again makes a new one, and the host must then be given the new one.',
          ...(host.previousUntil === null
            ? []
            : [
                host.previousCount === 1
                  ? `The secret the host has now still signs until ${host.previousUntil.toISOString()}: calls carry a signature with it and one with the new secret until then. Set the new one at the host before that.`
                  : `${host.previousCount} earlier secrets still sign until ${host.previousUntil.toISOString()}, each with a signature of its own beside the new one: the host is answered whichever of them it has. Set the new one at the host before that.`,
              ]),
          ...(host.movedOrigin
            ? [
                'The host is at another origin now: calls are signed with the new secret only, and no earlier secret is sent.',
              ]
            : []),
          'Hand it over directly: never paste it into a chat, a ticket or an email.',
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
