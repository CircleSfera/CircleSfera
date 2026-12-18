import { Inject, Injectable } from '@nestjs/common';
import { openSecret } from '../auth/secret-box.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type AccountCardProvider,
  type AgentDirectory,
  type AgentSummary,
  type HandoverCase,
  type HandoverGateway,
  ORGANIZATION_SCOPE,
  type OrganizationScope,
  type RequesterDirectory,
  type RequesterSummary,
  type ServiceLevel,
  type ServiceLevelProvider,
} from './helpdesk-host.contracts.js';
import { HOST_CONFIG, type HostConfig } from './host.config.js';
import {
  HostClient,
  type HostEndpoint,
  HostUnavailableError,
} from './host-client.js';
import { hostBaseUrlOf } from './host-endpoint.js';

/** The path of each contract under the host's base URL. */
export const HOST_CONTRACT = {
  describeRequesters: 'requester-directory/describe',
  describeAgents: 'agent-directory/describe',
  assignableAgents: 'agent-directory/assignable',
  levelOf: 'service-level/level-of',
  accountCard: 'account-card',
  openHandover: 'handover/open',
  withdrawHandover: 'handover/withdraw',
  handoverCases: 'handover/cases',
} as const;

type HostContract = (typeof HOST_CONTRACT)[keyof typeof HOST_CONTRACT];

/** Where and how each organization's host is called, read from its record. */
@Injectable()
export class HostEndpoints {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(HOST_CONFIG) private readonly config: HostConfig,
    @Inject(HostClient) private readonly client: HostClient,
  ) {}

  /**
   * The endpoint of this organization's host, for a call of this contract.
   * Throws HostUnavailableError when there is none ('not-configured',
   * nothing logged) or when it cannot be used (logged). Read on every call,
   * by its key: the operator's command changes it from another process,
   * which a cache in this one would not hear of.
   */
  async endpointOf(
    organizationId: string,
    contract: string,
  ): Promise<HostEndpoint> {
    const organization = await this.prisma.helpdeskOrganization.findUnique({
      where: { id: organizationId },
      select: {
        slug: true,
        hostBaseUrl: true,
        hostSigningSecret: true,
        hostSigningSecretsPrevious: true,
        hostSigningSecretPreviousUntil: true,
      },
    });
    if (!organization?.hostBaseUrl || !organization.hostSigningSecret) {
      // No host to call is a state, not a failure: nothing is logged.
      throw new HostUnavailableError(contract, 'not-configured');
    }
    const baseUrl = hostBaseUrlOf(
      organization.hostBaseUrl,
      this.config.allowLocalHttp,
    );
    if (baseUrl === null) {
      throw this.client.failure(
        organization.slug,
        contract,
        'invalid-endpoint',
      );
    }
    let secret: string;
    try {
      secret = openSecret(
        this.config.signingSecretKey,
        organization.hostSigningSecret,
      );
    } catch {
      throw this.client.failure(
        organization.slug,
        contract,
        'unreadable-secret',
      );
    }
    const secrets = [secret];
    const until = organization.hostSigningSecretPreviousUntil;
    if (until && until.getTime() > this.client.now()) {
      // The earlier secrets, newest first, only ease the change at the
      // host: one that cannot be opened is left out, the others still sign.
      for (const previous of organization.hostSigningSecretsPrevious) {
        try {
          secrets.push(openSecret(this.config.signingSecretKey, previous));
        } catch {}
      }
    }
    return { organization: organization.slug, baseUrl, secrets };
  }
}

/**
 * Calls the host of the organization the current request belongs to. The
 * organization comes from the scope, never from what is asked.
 */
@Injectable()
export class HostCaller {
  constructor(
    @Inject(ORGANIZATION_SCOPE) private readonly scope: OrganizationScope,
    @Inject(HostEndpoints) private readonly endpoints: HostEndpoints,
    @Inject(HostClient) private readonly client: HostClient,
  ) {}

  /**
   * Throws HostUnavailableError when the organization has no usable
   * endpoint, without calling anything, or when the call fails.
   */
  async call<T>(
    contract: HostContract,
    payload: object,
    read: (answer: unknown) => T | undefined,
  ): Promise<T> {
    const endpoint = await this.endpoints.endpointOf(
      this.scope.current(),
      contract,
    );
    return this.client.call(endpoint, contract, payload, read);
  }
}

/**
 * The plain answer when the host gives none. Anything else, such as the
 * Help Desk's own database failing, is not hidden behind it.
 */
async function orFallback<T>(call: Promise<T>, fallback: () => T): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof HostUnavailableError) return fallback();
    throw error;
  }
}

// The answers are checked by hand, field by field, and only the fields a
// contract names are kept: nothing else the host sends goes further.

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isString(value);
}

/**
 * The entries of `answer[field]` for the references asked, each checked by
 * `entry`; a reference the host left out stays out, and one it was not
 * asked for is ignored. Undefined when any entry asked for is malformed.
 */
function mapOf<T>(
  answer: unknown,
  field: string,
  refs: string[],
  entry: (value: unknown) => T | undefined,
): Map<string, T> | undefined {
  if (!isObject(answer) || !isObject(answer[field])) return undefined;
  const entries = answer[field];
  const found = new Map<string, T>();
  for (const ref of refs) {
    if (!Object.hasOwn(entries, ref)) continue;
    const value = entry(entries[ref]);
    if (value === undefined) return undefined;
    found.set(ref, value);
  }
  return found;
}

function requesterOf(value: unknown): RequesterSummary | undefined {
  if (!isObject(value) || !isString(value.id) || !isString(value.email)) {
    return undefined;
  }
  const { profile } = value;
  if (profile === null) return { id: value.id, email: value.email, profile };
  if (
    !isObject(profile) ||
    !isString(profile.username) ||
    !isNullableString(profile.avatar) ||
    !(profile.fullName === undefined || isNullableString(profile.fullName))
  ) {
    return undefined;
  }
  return {
    id: value.id,
    email: value.email,
    profile: {
      username: profile.username,
      avatar: profile.avatar,
      ...(profile.fullName === undefined ? {} : { fullName: profile.fullName }),
    },
  };
}

function agentOf(value: unknown): AgentSummary | undefined {
  if (!isObject(value) || !isString(value.ref) || !isString(value.name)) {
    return undefined;
  }
  return { ref: value.ref, name: value.name };
}

function handoverCaseOf(value: unknown): HandoverCase | undefined {
  if (
    !isObject(value) ||
    !isString(value.id) ||
    !isString(value.status) ||
    typeof value.pending !== 'boolean'
  ) {
    return undefined;
  }
  return { id: value.id, status: value.status, pending: value.pending };
}

const SERVICE_LEVELS: readonly ServiceLevel[] = ['STANDARD', 'PRIORITY'];

@Injectable()
export class HttpRequesterDirectory implements RequesterDirectory {
  constructor(@Inject(HostCaller) private readonly host: HostCaller) {}

  async describe(requesterRefs: string[]) {
    if (requesterRefs.length === 0) return new Map<string, RequesterSummary>();
    return orFallback(
      this.host.call(
        HOST_CONTRACT.describeRequesters,
        { requesterRefs },
        (answer) => mapOf(answer, 'requesters', requesterRefs, requesterOf),
      ),
      () => new Map<string, RequesterSummary>(),
    );
  }
}

@Injectable()
export class HttpAgentDirectory implements AgentDirectory {
  constructor(@Inject(HostCaller) private readonly host: HostCaller) {}

  async describe(agentRefs: string[]) {
    if (agentRefs.length === 0) return new Map<string, string>();
    return orFallback(
      this.host.call(HOST_CONTRACT.describeAgents, { agentRefs }, (answer) =>
        mapOf(answer, 'agents', agentRefs, (name) =>
          isString(name) ? name : undefined,
        ),
      ),
      () => new Map<string, string>(),
    );
  }

  async assignable() {
    return orFallback(
      this.host.call(HOST_CONTRACT.assignableAgents, {}, (answer) => {
        if (!isObject(answer) || !Array.isArray(answer.agents)) {
          return undefined;
        }
        const agents = answer.agents.map(agentOf);
        return agents.every((agent) => agent !== undefined)
          ? (agents as AgentSummary[])
          : undefined;
      }),
      (): AgentSummary[] => [],
    );
  }
}

@Injectable()
export class HttpServiceLevelProvider implements ServiceLevelProvider {
  constructor(@Inject(HostCaller) private readonly host: HostCaller) {}

  async levelOf(requesterRef: string) {
    return orFallback(
      this.host.call(HOST_CONTRACT.levelOf, { requesterRef }, (answer) =>
        isObject(answer)
          ? SERVICE_LEVELS.find((level) => level === answer.level)
          : undefined,
      ),
      (): ServiceLevel => 'STANDARD',
    );
  }
}

@Injectable()
export class HttpAccountCardProvider implements AccountCardProvider {
  constructor(@Inject(HostCaller) private readonly host: HostCaller) {}

  async accountCard(requesterRef: string) {
    return orFallback(
      this.host.call(HOST_CONTRACT.accountCard, { requesterRef }, (answer) =>
        isObject(answer) && (answer.card === null || isObject(answer.card))
          ? answer.card
          : undefined,
      ),
      () => null,
    );
  }
}

/**
 * Handing a ticket over changes something at the host: when the host does
 * not answer, the agent is told (HostUnavailableError), never answered as if
 * it had worked. Reading where cases stand falls back to knowing nothing.
 */
@Injectable()
export class HttpHandoverGateway implements HandoverGateway {
  constructor(@Inject(HostCaller) private readonly host: HostCaller) {}

  async open(ticket: {
    id: string;
    requesterRef: string | null;
    subject: string;
    message: string;
  }) {
    return this.host.call(
      HOST_CONTRACT.openHandover,
      {
        ticket: {
          id: ticket.id,
          requesterRef: ticket.requesterRef,
          subject: ticket.subject,
          message: ticket.message,
        },
      },
      (answer) => {
        if (!isObject(answer)) return undefined;
        if (answer.caseRef === null) return null;
        return isString(answer.caseRef) && answer.caseRef !== ''
          ? { caseRef: answer.caseRef }
          : undefined;
      },
    );
  }

  async withdraw(caseRef: string) {
    await this.host.call(
      HOST_CONTRACT.withdrawHandover,
      { caseRef },
      (answer) => (isObject(answer) ? true : undefined),
    );
  }

  async cases(caseRefs: string[]) {
    if (caseRefs.length === 0) return new Map<string, HandoverCase>();
    return orFallback(
      this.host.call(HOST_CONTRACT.handoverCases, { caseRefs }, (answer) =>
        mapOf(answer, 'cases', caseRefs, handoverCaseOf),
      ),
      () => new Map<string, HandoverCase>(),
    );
  }
}
