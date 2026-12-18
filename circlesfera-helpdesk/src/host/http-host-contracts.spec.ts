import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sealSecret } from '../auth/secret-box.js';
import {
  clearOrganizationHost,
  createOrganization,
  setOrganizationHost,
} from '../cli/commands.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import { newAuthKey } from '../testing/helpdesk-app.js';
import {
  ACCOUNT_CARD_PROVIDER,
  type AccountCardProvider,
  AGENT_DIRECTORY,
  type AgentDirectory,
  HANDOVER_GATEWAY,
  type HandoverGateway,
  ORGANIZATION_SCOPE,
  REQUESTER_DIRECTORY,
  type RequesterDirectory,
  SERVICE_LEVEL_PROVIDER,
  type ServiceLevelProvider,
} from './helpdesk-host.contracts.js';
import { loadHostConfig } from './host.config.js';
import { hostModule } from './host.module.js';
import { HostClient, HostUnavailableError } from './host-client.js';
import { signHostRequest, verifyHostSignature } from './host-signature.js';
import {
  HttpAccountCardProvider,
  HttpAgentDirectory,
  HttpHandoverGateway,
  HttpRequesterDirectory,
  HttpServiceLevelProvider,
} from './http-host-contracts.js';

type Db = Parameters<typeof createOrganization>[0];
type Answer = (body: any) => Response | Promise<Response>;
/** A contract's name, a call of it, and its plain fallback. */
type Query = [string, () => Promise<unknown>, unknown];

const NOW_MS = 1_797_580_800_000;

const scope = { organizationId: '', current: () => scope.organizationId };

/** Where the current request's organization comes from, in these tests. */
@Module({
  providers: [{ provide: ORGANIZATION_SCOPE, useValue: scope }],
  exports: [ORGANIZATION_SCOPE],
})
class TestScopeModule {}

function json(value: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(value), init);
}

/**
 * The hosts the tests call, by base URL. Each knows the one organization it
 * serves and verifies the signature with its secret, over that organization
 * and the contract called, as a host does; it refuses a call that fails it.
 */
class FakeHosts {
  readonly calls: {
    url: string;
    organization: string;
    body: any;
    signature: string;
    rawBody: string;
  }[] = [];
  private readonly hosts = new Map<
    string,
    { organization: string; secret: string; answers: Map<string, Answer> }
  >();
  hang = false;

  add(baseUrl: string, organization: string, secret: string) {
    this.hosts.set(baseUrl, { organization, secret, answers: new Map() });
  }

  /** The host takes another secret, as its operator sets the new one. */
  setSecret(baseUrl: string, secret: string) {
    (this.hosts.get(baseUrl) as { secret: string }).secret = secret;
  }

  answer(baseUrl: string, contract: string, answer: Answer) {
    this.hosts.get(baseUrl)?.answers.set(contract, answer);
  }

  readonly fetch = vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const rawBody = init.body as string;
    const call = {
      url,
      organization: headers['X-Helpdesk-Organization'],
      body: JSON.parse(rawBody),
      signature: headers['X-Helpdesk-Signature'],
      rawBody,
    };
    this.calls.push(call);
    if (this.hang) {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason),
        );
      });
    }
    for (const [baseUrl, host] of this.hosts) {
      if (!url.startsWith(`${baseUrl}/`)) continue;
      const contract = url.slice(baseUrl.length + 1);
      if (
        !verifyHostSignature(
          host.secret,
          call.signature,
          { organization: host.organization, contract, body: rawBody },
          NOW_MS / 1000,
        )
      ) {
        return json({ error: 'bad signature' }, { status: 401 });
      }
      const answer = host.answers.get(contract);
      return answer ? answer(call.body) : json({}, { status: 404 });
    }
    throw new TypeError('fetch failed');
  });
}

describe('the host contracts over HTTP', () => {
  let prisma: FakePrisma;
  let db: Db;
  let hosts: FakeHosts;
  let warnings: string[];
  let requesters: RequesterDirectory;
  let agents: AgentDirectory;
  let serviceLevel: ServiceLevelProvider;
  let accountCards: AccountCardProvider;
  let handover: HandoverGateway;
  let acme: { id: string; baseUrl: string; secret: string };
  const config = () => loadHostConfig();

  beforeEach(async () => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
    prisma = new FakePrisma();
    db = prisma as unknown as Db;
    hosts = new FakeHosts();
    warnings = [];
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, hostModule(TestScopeModule)],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(HostClient)
      .useValue(
        new HostClient({
          fetch: hosts.fetch as unknown as typeof fetch,
          now: () => NOW_MS,
          timeoutMs: 20,
          warn: (line) => warnings.push(line),
        }),
      )
      .compile();
    requesters = moduleRef.get(REQUESTER_DIRECTORY);
    agents = moduleRef.get(AGENT_DIRECTORY);
    serviceLevel = moduleRef.get(SERVICE_LEVEL_PROVIDER);
    accountCards = moduleRef.get(ACCOUNT_CARD_PROVIDER);
    handover = moduleRef.get(HANDOVER_GATEWAY);

    const { id } = await createOrganization(db, { slug: 'acme', name: 'Acme' });
    const host = await setOrganizationHost(db, config(), {
      organization: 'acme',
      url: 'https://acme.example.test/helpdesk/',
    });
    acme = { id, baseUrl: host.baseUrl, secret: host.secret };
    hosts.add(acme.baseUrl, 'acme', acme.secret);
    scope.organizationId = id;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Every query contract, called once, with its plain fallback. */
  const queries = (): Query[] => [
    [
      'requester-directory/describe',
      () => requesters.describe(['user-1']),
      new Map(),
    ],
    ['agent-directory/describe', () => agents.describe(['agent-1']), new Map()],
    ['agent-directory/assignable', () => agents.assignable(), []],
    [
      'service-level/level-of',
      () => serviceLevel.levelOf('user-1'),
      'STANDARD',
    ],
    ['account-card', () => accountCards.accountCard('user-1'), null],
    ['handover/cases', () => handover.cases(['case-1']), new Map()],
  ];

  it('calls hosts with a client of its own when nothing replaces it', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, hostModule(TestScopeModule)],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    expect(moduleRef.get(HostClient, { strict: false })).toBeInstanceOf(
      HostClient,
    );
  });

  it('binds each contract symbol to its call over HTTP', () => {
    expect(requesters).toBeInstanceOf(HttpRequesterDirectory);
    expect(agents).toBeInstanceOf(HttpAgentDirectory);
    expect(serviceLevel).toBeInstanceOf(HttpServiceLevelProvider);
    expect(accountCards).toBeInstanceOf(HttpAccountCardProvider);
    expect(handover).toBeInstanceOf(HttpHandoverGateway);
  });

  describe('when the host answers', () => {
    it('describes the requesters asked for, leaving the unknown out and keeping only the named fields', async () => {
      hosts.answer(acme.baseUrl, 'requester-directory/describe', () =>
        json({
          requesters: {
            'user-1': {
              id: 'user-1',
              email: 'ada@example.com',
              profile: { username: 'ada', avatar: null, fullName: 'Ada L.' },
              passwordHash: 'never passed on',
            },
            'user-2': {
              id: 'user-2',
              email: 'bob@example.com',
              profile: { username: 'bob', avatar: 'https://cdn/b.png' },
            },
            'user-3': { id: 'user-3', email: 'cy@example.com', profile: null },
            'not-asked': {
              id: 'not-asked',
              email: 'x@example.com',
              profile: null,
            },
          },
        }),
      );

      const found = await requesters.describe([
        'user-1',
        'user-2',
        'user-3',
        'gone',
      ]);

      expect(hosts.calls[0].url).toBe(
        'https://acme.example.test/helpdesk/requester-directory/describe',
      );
      expect(hosts.calls[0].body).toEqual({
        requesterRefs: ['user-1', 'user-2', 'user-3', 'gone'],
      });
      expect([...found.entries()]).toEqual([
        [
          'user-1',
          {
            id: 'user-1',
            email: 'ada@example.com',
            profile: { username: 'ada', avatar: null, fullName: 'Ada L.' },
          },
        ],
        [
          'user-2',
          {
            id: 'user-2',
            email: 'bob@example.com',
            profile: { username: 'bob', avatar: 'https://cdn/b.png' },
          },
        ],
        ['user-3', { id: 'user-3', email: 'cy@example.com', profile: null }],
      ]);
    });

    it('describes agents and lists the assignable ones', async () => {
      hosts.answer(acme.baseUrl, 'agent-directory/describe', () =>
        json({ agents: { 'agent-1': 'Ada', 'agent-9': 'Not asked' } }),
      );
      hosts.answer(acme.baseUrl, 'agent-directory/assignable', () =>
        json({
          agents: [
            { ref: 'agent-1', name: 'Ada', email: 'never passed on' },
            { ref: 'agent-2', name: 'Bob' },
          ],
        }),
      );

      const names = await agents.describe(['agent-1', 'agent-2']);
      const assignable = await agents.assignable();

      expect([...names.entries()]).toEqual([['agent-1', 'Ada']]);
      expect(hosts.calls[0].body).toEqual({
        agentRefs: ['agent-1', 'agent-2'],
      });
      expect(assignable).toEqual([
        { ref: 'agent-1', name: 'Ada' },
        { ref: 'agent-2', name: 'Bob' },
      ]);
      expect(hosts.calls[1].body).toEqual({});
    });

    it('takes the service level the host decides', async () => {
      hosts.answer(acme.baseUrl, 'service-level/level-of', (body) =>
        json({ level: body.requesterRef === 'vip' ? 'PRIORITY' : 'STANDARD' }),
      );

      expect(await serviceLevel.levelOf('vip')).toBe('PRIORITY');
      expect(await serviceLevel.levelOf('someone')).toBe('STANDARD');
      expect(hosts.calls[0].body).toEqual({ requesterRef: 'vip' });
    });

    it('gives the account card, or null for a requester the host no longer knows', async () => {
      hosts.answer(acme.baseUrl, 'account-card', (body) =>
        json({
          card:
            body.requesterRef === 'gone' ? null : { plan: 'Pro', since: 2024 },
        }),
      );

      expect(await accountCards.accountCard('user-1')).toEqual({
        plan: 'Pro',
        since: 2024,
      });
      expect(await accountCards.accountCard('gone')).toBeNull();
    });

    it('opens, reads and withdraws a handover case', async () => {
      hosts.answer(acme.baseUrl, 'handover/open', (body) =>
        json({ caseRef: body.ticket.requesterRef === null ? null : 'case-1' }),
      );
      hosts.answer(acme.baseUrl, 'handover/cases', () =>
        json({
          cases: {
            'case-1': {
              id: 'case-1',
              status: 'IN_REVIEW',
              pending: true,
              notes: 'x',
            },
          },
        }),
      );
      hosts.answer(acme.baseUrl, 'handover/withdraw', () => json({}));
      const ticket = {
        id: 'ticket-1',
        requesterRef: 'user-1',
        subject: 'Help',
        message: 'My account',
      };

      expect(await handover.open(ticket)).toEqual({ caseRef: 'case-1' });
      expect(await handover.open({ ...ticket, requesterRef: null })).toBeNull();
      const cases = await handover.cases(['case-1', 'case-2']);
      await handover.withdraw('case-1');

      expect(hosts.calls[0].body).toEqual({ ticket });
      expect([...cases.entries()]).toEqual([
        ['case-1', { id: 'case-1', status: 'IN_REVIEW', pending: true }],
      ]);
      expect(hosts.calls[3].body).toEqual({ caseRef: 'case-1' });
    });

    it('asks nothing for an empty list of references', async () => {
      expect(await requesters.describe([])).toEqual(new Map());
      expect(await agents.describe([])).toEqual(new Map());
      expect(await handover.cases([])).toEqual(new Map());
      expect(hosts.fetch).not.toHaveBeenCalled();
    });
  });

  describe('when the host does not answer in time', () => {
    beforeEach(() => {
      hosts.hang = true;
    });

    it.each([0, 1, 2, 3, 4, 5])(
      'query %i falls back to the plain answer',
      async (index) => {
        const [contract, call, fallback] = queries()[index];

        expect(await call()).toEqual(fallback);
        expect(warnings).toEqual([
          `Host call ${contract} for organization acme failed: timeout`,
        ]);
      },
    );

    it('opening or withdrawing a handover tells the caller', async () => {
      const open = handover.open({
        id: 'ticket-1',
        requesterRef: 'user-1',
        subject: 'Help',
        message: 'My account',
      });
      await expect(open).rejects.toBeInstanceOf(HostUnavailableError);
      await expect(open).rejects.toMatchObject({
        contract: 'handover/open',
        reason: 'timeout',
      });
      await expect(handover.withdraw('case-1')).rejects.toMatchObject({
        contract: 'handover/withdraw',
        reason: 'timeout',
      });
    });
  });

  describe('when the host answers with an error', () => {
    it.each([0, 1, 2, 3, 4, 5])(
      'query %i falls back to the plain answer',
      async (index) => {
        const [contract, call, fallback] = queries()[index];
        hosts.answer(acme.baseUrl, contract, () =>
          json({ error: 'down' }, { status: 503 }),
        );

        expect(await call()).toEqual(fallback);
        expect(warnings).toEqual([
          `Host call ${contract} for organization acme failed: status`,
        ]);
      },
    );

    it('opening or withdrawing a handover tells the caller', async () => {
      hosts.answer(acme.baseUrl, 'handover/open', () =>
        json({}, { status: 500 }),
      );

      await expect(
        handover.open({
          id: 'ticket-1',
          requesterRef: 'user-1',
          subject: 'Help',
          message: 'My account',
        }),
      ).rejects.toMatchObject({ reason: 'status' });
      // No answer set for withdraw: the host says 404.
      await expect(handover.withdraw('case-1')).rejects.toMatchObject({
        reason: 'status',
      });
    });
  });

  describe('when the host answers something malformed', () => {
    const cases: [string, unknown][] = [
      ['requester-directory/describe', { requesters: [] }],
      ['requester-directory/describe', { nothing: true }],
      ['requester-directory/describe', ['a list']],
      ['requester-directory/describe', { requesters: { 'user-1': 'Ada' } }],
      [
        'requester-directory/describe',
        { requesters: { 'user-1': { id: 'user-1' } } },
      ],
      [
        'requester-directory/describe',
        {
          requesters: {
            'user-1': { id: 'user-1', email: 'a@b.c', profile: 'ada' },
          },
        },
      ],
      [
        'requester-directory/describe',
        {
          requesters: {
            'user-1': {
              id: 'user-1',
              email: 'a@b.c',
              profile: { username: 1, avatar: null },
            },
          },
        },
      ],
      [
        'requester-directory/describe',
        {
          requesters: {
            'user-1': {
              id: 'user-1',
              email: 'a@b.c',
              profile: { username: 'a', avatar: 2 },
            },
          },
        },
      ],
      [
        'requester-directory/describe',
        {
          requesters: {
            'user-1': {
              id: 'user-1',
              email: 'a@b.c',
              profile: { username: 'a', avatar: null, fullName: 3 },
            },
          },
        },
      ],
      ['agent-directory/describe', { agents: { 'agent-1': 7 } }],
      ['agent-directory/assignable', { agents: {} }],
      ['agent-directory/assignable', null],
      ['agent-directory/assignable', { agents: [{ ref: 'agent-1' }] }],
      [
        'agent-directory/assignable',
        { agents: [{ ref: 'agent-1', name: 'Ada' }, 'Bob'] },
      ],
      ['service-level/level-of', { level: 'GOLD' }],
      ['service-level/level-of', 'PRIORITY'],
      ['account-card', { card: 'Pro' }],
      ['account-card', { card: ['Pro'] }],
      ['account-card', {}],
      ['account-card', 42],
      [
        'handover/cases',
        { cases: { 'case-1': { id: 'case-1', status: 'X' } } },
      ],
      [
        'handover/cases',
        { cases: { 'case-1': { id: 'case-1', status: 1, pending: true } } },
      ],
      [
        'handover/cases',
        { cases: { 'case-1': { status: 'X', pending: true } } },
      ],
      ['handover/cases', { cases: { 'case-1': null } }],
    ];

    it.each(cases)(
      '%s with %j falls back to the plain answer',
      async (contract, answer) => {
        hosts.answer(acme.baseUrl, contract, () => json(answer));
        const [, call, fallback] = queries().find(
          ([name]) => name === contract,
        ) as Query;

        expect(await call()).toEqual(fallback);
        expect(warnings).toEqual([
          `Host call ${contract} for organization acme failed: invalid-response`,
        ]);
      },
    );

    it.each([[{}], [{ caseRef: '' }], [{ caseRef: 12 }], [['case-1']]])(
      'opening a handover with %j tells the caller',
      async (answer) => {
        hosts.answer(acme.baseUrl, 'handover/open', () => json(answer));

        await expect(
          handover.open({
            id: 'ticket-1',
            requesterRef: 'user-1',
            subject: 'Help',
            message: 'My account',
          }),
        ).rejects.toMatchObject({ reason: 'invalid-response' });
      },
    );

    it('withdrawing a handover with an answer that is not an object tells the caller', async () => {
      hosts.answer(acme.baseUrl, 'handover/withdraw', () => json('done'));

      await expect(handover.withdraw('case-1')).rejects.toMatchObject({
        reason: 'invalid-response',
      });
    });
  });

  describe('for an organization without a host', () => {
    beforeEach(async () => {
      await clearOrganizationHost(db, { organization: 'acme' });
    });

    it.each([0, 1, 2, 3, 4, 5])(
      'query %i gives the plain answer and calls nothing',
      async (index) => {
        const [, call, fallback] = queries()[index];

        expect(await call()).toEqual(fallback);
        expect(hosts.fetch).not.toHaveBeenCalled();
        // Having no host is a state, not a failure.
        expect(warnings).toEqual([]);
      },
    );

    it('opening or withdrawing a handover tells the caller, and calls nothing', async () => {
      await expect(
        handover.open({
          id: 'ticket-1',
          requesterRef: 'user-1',
          subject: 'Help',
          message: 'My account',
        }),
      ).rejects.toMatchObject({
        contract: 'handover/open',
        reason: 'not-configured',
      });
      await expect(handover.withdraw('case-1')).rejects.toBeInstanceOf(
        HostUnavailableError,
      );
      expect(hosts.fetch).not.toHaveBeenCalled();
    });

    it('treats a base URL without its secret as no host', async () => {
      prisma.rows('helpdeskOrganization')[0].hostBaseUrl =
        'https://acme.example.test/helpdesk';

      expect(await serviceLevel.levelOf('user-1')).toBe('STANDARD');
      expect(hosts.fetch).not.toHaveBeenCalled();
    });

    it('treats an organization it does not know as one without a host', async () => {
      scope.organizationId = 'no-such-organization';

      expect(await accountCards.accountCard('user-1')).toBeNull();
      expect(hosts.fetch).not.toHaveBeenCalled();
    });
  });

  describe('with an endpoint it cannot use', () => {
    it.each([
      'http://acme.example.test/helpdesk',
      'https://10.0.0.5/helpdesk',
      'https://169.254.169.254',
      'https://[::ffff:127.0.0.1]',
      'https://internal.localhost',
    ])('calls nothing when the kept URL breaks the rules: %s', async (url) => {
      prisma.rows('helpdeskOrganization')[0].hostBaseUrl = url;

      expect(await serviceLevel.levelOf('user-1')).toBe('STANDARD');
      expect(hosts.fetch).not.toHaveBeenCalled();
      expect(warnings).toEqual([
        'Host call service-level/level-of for organization acme failed: invalid-endpoint',
      ]);
    });

    it('calls nothing when the secret was sealed with another key', async () => {
      prisma.rows('helpdeskOrganization')[0].hostSigningSecret = sealSecret(
        Buffer.alloc(32, 7),
        acme.secret,
      );

      expect(await serviceLevel.levelOf('user-1')).toBe('STANDARD');
      expect(hosts.fetch).not.toHaveBeenCalled();
      expect(warnings).toEqual([
        'Host call service-level/level-of for organization acme failed: unreadable-secret',
      ]);
    });
  });

  describe('while its signing secret is being replaced', () => {
    let rotated: Awaited<ReturnType<typeof setOrganizationHost>>;
    const signatureCount = () =>
      (hosts.calls.at(-1)?.signature.split(',v1=').length ?? 1) - 1;

    beforeEach(async () => {
      hosts.answer(acme.baseUrl, 'service-level/level-of', () =>
        json({ level: 'PRIORITY' }),
      );
      // The operator runs the command again at the time the calls are made.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW_MS);
      rotated = await setOrganizationHost(db, config(), {
        organization: 'acme',
        url: acme.baseUrl,
      });
      vi.useRealTimers();
    });

    it('signs with both secrets, so the host is answered before and after it takes the new one', async () => {
      expect(rotated.secret).not.toBe(acme.secret);

      // The host still has the old secret.
      expect(await serviceLevel.levelOf('user-1')).toBe('PRIORITY');
      hosts.setSecret(acme.baseUrl, rotated.secret);
      expect(await serviceLevel.levelOf('user-1')).toBe('PRIORITY');

      expect(signatureCount()).toBe(2);
      expect(warnings).toEqual([]);
    });

    /** A third secret, C, printed while the window A to B opened is still open. */
    async function rotateAgain() {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW_MS + 60_000);
      const third = await setOrganizationHost(db, config(), {
        organization: 'acme',
        url: acme.baseUrl,
      });
      vi.useRealTimers();
      return third.secret;
    }

    it('run again within the window, A then B then C: a host holding any of them is answered', async () => {
      const [a, b, c] = [acme.secret, rotated.secret, await rotateAgain()];

      for (const held of [a, b, c]) {
        hosts.setSecret(acme.baseUrl, held);
        expect(await serviceLevel.levelOf('user-1')).toBe('PRIORITY');
        // Newest first: C, then B, then A.
        expect(signatureCount()).toBe(3);
      }
      const call = hosts.calls.at(-1) as (typeof hosts.calls)[number];
      const signed = {
        organization: 'acme',
        contract: 'service-level/level-of',
        body: call.rawBody,
      };
      const values = call.signature.split(',v1=').slice(1);
      // Every value of the call is made over its one nonce.
      const nonce = /,n=([0-9a-f]{32}),/.exec(call.signature)?.[1];
      expect(
        [c, b, a].map((secret) =>
          values.indexOf(
            signHostRequest(secret, signed, NOW_MS / 1000, nonce).split(
              ',v1=',
            )[1],
          ),
        ),
      ).toEqual([0, 1, 2]);
      expect(warnings).toEqual([]);
    });

    it('signs with the new secret only once the window has closed: every earlier secret is dropped', async () => {
      const [a, b, c] = [acme.secret, rotated.secret, await rotateAgain()];
      prisma.rows('helpdeskOrganization')[0].hostSigningSecretPreviousUntil =
        new Date(NOW_MS);

      // A host that never took the newest secret is now refused.
      for (const held of [a, b]) {
        hosts.setSecret(acme.baseUrl, held);
        expect(await serviceLevel.levelOf('user-1')).toBe('STANDARD');
        expect(signatureCount()).toBe(1);
      }
      hosts.setSecret(acme.baseUrl, c);
      expect(await serviceLevel.levelOf('user-1')).toBe('PRIORITY');
    });

    it('moved to another origin, signs for the new host with its new secret only', async () => {
      const moved = await setOrganizationHost(db, config(), {
        organization: 'acme',
        url: 'https://moved.example.test',
      });
      hosts.add(moved.baseUrl, 'acme', moved.secret);
      hosts.answer(moved.baseUrl, 'service-level/level-of', () =>
        json({ level: 'PRIORITY' }),
      );

      expect(await serviceLevel.levelOf('user-1')).toBe('PRIORITY');
      const call = hosts.calls.at(-1) as (typeof hosts.calls)[number];
      expect(call.url).toBe(
        'https://moved.example.test/service-level/level-of',
      );
      expect(signatureCount()).toBe(1);
      const signed = {
        organization: 'acme',
        contract: 'service-level/level-of',
        body: call.rawBody,
      };
      for (const old of [acme.secret, rotated.secret]) {
        expect(
          verifyHostSignature(old, call.signature, signed, NOW_MS / 1000),
        ).toBe(false);
      }
    });

    it('leaves out an earlier secret it cannot open, and signs with the others', async () => {
      const [a, b, c] = [acme.secret, rotated.secret, await rotateAgain()];
      // B, the newest earlier secret, was sealed with another key.
      const row = prisma.rows('helpdeskOrganization')[0];
      row.hostSigningSecretsPrevious = [
        sealSecret(Buffer.alloc(32, 7), b),
        row.hostSigningSecretsPrevious[1],
      ];

      for (const held of [a, c]) {
        hosts.setSecret(acme.baseUrl, held);
        expect(await serviceLevel.levelOf('user-1')).toBe('PRIORITY');
        expect(signatureCount()).toBe(2);
      }
      hosts.setSecret(acme.baseUrl, b);
      expect(await serviceLevel.levelOf('user-1')).toBe('STANDARD');
    });
  });

  it('lets a failure of its own database through, not hidden behind the fallback', async () => {
    vi.spyOn(prisma.helpdeskOrganization, 'findUnique').mockRejectedValueOnce(
      new Error('connection lost'),
    );

    await expect(serviceLevel.levelOf('user-1')).rejects.toThrow(
      'connection lost',
    );
  });

  describe('with two organizations', () => {
    let globex: { id: string; baseUrl: string; secret: string };

    beforeEach(async () => {
      const { id } = await createOrganization(db, {
        slug: 'globex',
        name: 'Globex',
      });
      const host = await setOrganizationHost(db, config(), {
        organization: 'globex',
        url: 'https://globex.example.test',
      });
      globex = { id, baseUrl: host.baseUrl, secret: host.secret };
      hosts.add(globex.baseUrl, 'globex', globex.secret);
      for (const [baseUrl, level] of [
        [acme.baseUrl, 'STANDARD'],
        [globex.baseUrl, 'PRIORITY'],
      ]) {
        hosts.answer(baseUrl, 'service-level/level-of', () => json({ level }));
      }
    });

    it('calls the host of the organization in scope, signed with its own secret', async () => {
      scope.organizationId = acme.id;
      const atAcme = await serviceLevel.levelOf('user-1');
      scope.organizationId = globex.id;
      const atGlobex = await serviceLevel.levelOf('user-1');

      expect(atAcme).toBe('STANDARD');
      expect(atGlobex).toBe('PRIORITY');
      const [toAcme, toGlobex] = hosts.calls;
      expect(toAcme.url).toBe(
        'https://acme.example.test/helpdesk/service-level/level-of',
      );
      expect(toAcme.organization).toBe('acme');
      expect(toGlobex.url).toBe(
        'https://globex.example.test/service-level/level-of',
      );
      expect(toGlobex.organization).toBe('globex');
      expect(acme.secret).not.toBe(globex.secret);
      const now = NOW_MS / 1000;
      const contract = 'service-level/level-of';
      const asAcme = { organization: 'acme', contract, body: toAcme.rawBody };
      const asGlobex = {
        organization: 'globex',
        contract,
        body: toGlobex.rawBody,
      };
      expect(
        verifyHostSignature(acme.secret, toAcme.signature, asAcme, now),
      ).toBe(true);
      // A call signed for one organization is not valid for the other: not
      // with its secret, and not under its slug even with the same secret.
      expect(
        verifyHostSignature(globex.secret, toAcme.signature, asGlobex, now),
      ).toBe(false);
      expect(
        verifyHostSignature(
          acme.secret,
          toAcme.signature,
          { ...asAcme, organization: 'globex' },
          now,
        ),
      ).toBe(false);
      expect(
        verifyHostSignature(acme.secret, toGlobex.signature, asGlobex, now),
      ).toBe(false);
    });

    it('is refused by the other host when sent there', async () => {
      // Globex's endpoint, kept with Acme's secret: Globex's host refuses it.
      const acmeRow = prisma
        .rows('helpdeskOrganization')
        .find((row) => row.id === acme.id) as Record<string, unknown>;
      acmeRow.hostBaseUrl = globex.baseUrl;
      scope.organizationId = acme.id;

      expect(await serviceLevel.levelOf('user-1')).toBe('STANDARD');
      expect(hosts.calls[0].url).toBe(
        'https://globex.example.test/service-level/level-of',
      );
      expect(warnings).toEqual([
        'Host call service-level/level-of for organization acme failed: status',
      ]);
    });
  });
});
