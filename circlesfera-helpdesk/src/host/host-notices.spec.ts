import { Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearOrganizationHost,
  createOrganization,
  setOrganizationHost,
} from '../cli/commands.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import { newAuthKey, useClock } from '../testing/helpdesk-app.js';
import {
  type NoticeTransaction,
  ORGANIZATION_SCOPE,
  REQUESTER_NOTIFIER,
  type RequesterNotifier,
  STAFF_ACTION_LOG,
  type StaffActionLog,
  TEAM_CHANNEL,
  type TeamChannel,
  type TicketNotice,
} from './helpdesk-host.contracts.js';
import { loadHostConfig } from './host.config.js';
import { hostModule } from './host.module.js';
import { HOST_CALL_TIMEOUT_MS, HostClient } from './host-client.js';
import {
  HostNoticeWorker,
  NOTICE_LEASE_MS,
  NOTICE_MAX_AGE_MS,
  NOTICE_MAX_ATTEMPTS,
  NOTICE_POLL_MS,
  NOTICE_PURGE_EVERY_MS,
  NOTICE_RETRY_BASE_MS,
  NOTICE_RETRY_CAP_MS,
  retryDelayMs,
} from './host-notice-worker.js';
import {
  DELIVERED_RETENTION_MS,
  EXPIRED,
  HostNoticeOutbox,
  HttpRequesterNotifier,
  HttpStaffActionLog,
  HttpTeamChannel,
  NOTICE_CONTRACT,
  OUT_OF_ATTEMPTS,
  tableIn,
  UNSENT_RETENTION_MS,
} from './host-notices.js';
import { verifyHostSignature } from './host-signature.js';
import { HostEndpoints } from './http-host-contracts.js';

type Db = Parameters<typeof createOrganization>[0];
type Row = Record<string, any>;

const DAY_MS = 24 * 60 * 60 * 1000;

const scope = { organizationId: '', current: () => scope.organizationId };

@Module({
  providers: [{ provide: ORGANIZATION_SCOPE, useValue: scope }],
  exports: [ORGANIZATION_SCOPE],
})
class TestScopeModule {}

/**
 * The hosts the notices go to, by base URL. Each knows the one organization
 * it serves and verifies the signature with its secret, as a host does; it
 * answers 204, or the status it is set to, or never when it hangs.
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
    { organization: string; secret: string; status: number }
  >();
  hang = false;

  add(baseUrl: string, organization: string, secret: string) {
    this.hosts.set(baseUrl, { organization, secret, status: 204 });
  }

  answerWith(baseUrl: string, status: number) {
    (this.hosts.get(baseUrl) as { status: number }).status = status;
  }

  readonly fetch = vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const rawBody = init.body as string;
    this.calls.push({
      url,
      organization: headers['X-Helpdesk-Organization'],
      body: JSON.parse(rawBody),
      signature: headers['X-Helpdesk-Signature'],
      rawBody,
    });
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
      const signed = verifyHostSignature(
        host.secret,
        headers['X-Helpdesk-Signature'],
        { organization: host.organization, contract, body: rawBody },
        Date.now() / 1000,
      );
      if (!signed) return new Response(null, { status: 401 });
      return new Response(null, { status: host.status });
    }
    throw new TypeError('fetch failed');
  });
}

const TICKET: TicketNotice = {
  id: 'ticket-1',
  reference: 42,
  subject: 'My account',
  email: 'ada@example.com',
  requesterRef: 'user-1',
  locale: 'en-GB',
  replyTo: 'reply+abc@help.example.test',
};

/** Lets a notice kept in the background be written. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the notices to the host', () => {
  let prisma: FakePrisma;
  let db: Db;
  let hosts: FakeHosts;
  let warnings: string[];
  let clock: ReturnType<typeof useClock>;
  let notifier: RequesterNotifier;
  let team: TeamChannel;
  let staffLog: StaffActionLog;
  let worker: HostNoticeWorker;
  let outbox: HostNoticeOutbox;
  let endpoints: HostEndpoints;
  let logWarn: ReturnType<typeof vi.spyOn>;
  let logError: ReturnType<typeof vi.spyOn>;
  let acme: { id: string; baseUrl: string; secret: string };

  const notices = () => prisma.rows('helpdeskHostNotice');
  const only = () => {
    expect(notices()).toHaveLength(1);
    return notices()[0];
  };
  /** Every line any part of the Help Desk logged. */
  const logged = () => [
    ...warnings,
    ...logWarn.mock.calls.map((call: unknown[]) => String(call[0])),
    ...logError.mock.calls.map((call: unknown[]) => String(call[0])),
  ];
  /** A claim now, as the worker makes it, as another instance would. */
  const claimNow = (limit = 20) => {
    const now = Date.now();
    return outbox.claim(
      new Date(now),
      limit,
      new Date(now + NOTICE_LEASE_MS),
      new Date(now - NOTICE_MAX_AGE_MS),
      NOTICE_MAX_ATTEMPTS,
    );
  };

  beforeEach(async () => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
    clock = useClock();
    logWarn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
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
          now: () => Date.now(),
          timeoutMs: 20,
          warn: (line) => warnings.push(line),
        }),
      )
      .compile();
    notifier = moduleRef.get(REQUESTER_NOTIFIER);
    team = moduleRef.get(TEAM_CHANNEL);
    staffLog = moduleRef.get(STAFF_ACTION_LOG);
    worker = moduleRef.get(HostNoticeWorker);
    outbox = moduleRef.get(HostNoticeOutbox);
    endpoints = moduleRef.get(HostEndpoints);

    const { id } = await createOrganization(db, { slug: 'acme', name: 'Acme' });
    const host = await setOrganizationHost(db, loadHostConfig(), {
      organization: 'acme',
      url: 'https://acme.example.test/helpdesk',
    });
    acme = { id, baseUrl: host.baseUrl, secret: host.secret };
    hosts.add(acme.baseUrl, 'acme', acme.secret);
    scope.organizationId = id;
  });

  afterEach(async () => {
    await worker.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('binds each notice symbol to its outbox implementation', () => {
    expect(notifier).toBeInstanceOf(HttpRequesterNotifier);
    expect(team).toBeInstanceOf(HttpTeamChannel);
    expect(staffLog).toBeInstanceOf(HttpStaffActionLog);
  });

  /**
   * A notice, how it is given (with the caller's transaction, when the test
   * passes one), and the body the host receives.
   */
  const cases = (): [
    string,
    (tx?: NoticeTransaction) => Promise<unknown>,
    object,
  ][] => [
    [
      NOTICE_CONTRACT.answer,
      (tx) => notifier.answer(TICKET, 'We fixed it.', tx),
      { ticket: TICKET, body: 'We fixed it.' },
    ],
    [
      NOTICE_CONTRACT.remind,
      (tx) =>
        notifier.remind(
          { ...TICKET, requesterRef: null, replyTo: undefined },
          3,
          tx,
        ),
      {
        ticket: { ...TICKET, requesterRef: null, replyTo: '' },
        solvedInDays: 3,
      },
    ],
    [
      NOTICE_CONTRACT.answer,
      // A ticket that gave no language says so, as null.
      (tx) => notifier.answer({ ...TICKET, locale: undefined }, 'Hi.', tx),
      { ticket: { ...TICKET, locale: null }, body: 'Hi.' },
    ],
    [
      NOTICE_CONTRACT.unmatchedSender,
      (tx) => notifier.unmatchedSender('someone@example.com', tx),
      { address: 'someone@example.com' },
    ],
    [
      NOTICE_CONTRACT.ticketOpened,
      (tx) =>
        team.ticketOpened(
          {
            id: 'ticket-1',
            reference: 42,
            subject: 'Not sent',
            message: 'Not sent either',
            email: 'ada@example.com',
          },
          tx,
        ),
      { ticket: { id: 'ticket-1', reference: 42 } },
    ],
    [
      NOTICE_CONTRACT.requesterReplied,
      (tx) => team.requesterReplied(TICKET, tx),
      { ticket: TICKET },
    ],
    [
      NOTICE_CONTRACT.emailInTrouble,
      (tx) =>
        team.emailInTrouble(
          {
            noTicket: 1,
            senderMismatch: 2,
            stuck: 3,
            addresses: ['not sent'],
          } as never,
          tx,
        ),
      { trouble: { noTicket: 1, senderMismatch: 2, stuck: 3 } },
    ],
    [
      NOTICE_CONTRACT.recordStaffAction,
      (tx) =>
        staffLog.record(
          'agent-1',
          'ticket-1',
          'Answered the ticket',
          undefined,
          tx,
        ),
      {
        agentRef: 'agent-1',
        targetId: 'ticket-1',
        details: 'Answered the ticket',
        target: 'ticket',
      },
    ],
    [
      NOTICE_CONTRACT.recordStaffAction,
      (tx) =>
        staffLog.record('agent-1', 'article-1', 'Published', 'article', tx),
      {
        agentRef: 'agent-1',
        targetId: 'article-1',
        details: 'Published',
        target: 'article',
      },
    ],
  ];

  it('runs every notice case below', () => {
    expect(cases()).toHaveLength(9);
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
    "notice %i is written with the caller's transaction when given one, never on its own",
    async (index) => {
      const [contract, give, body] = cases()[index];
      const create = vi.fn().mockResolvedValue({ id: 'notice-1' });

      await give({ helpdeskHostNotice: { create } } as never);

      expect(create).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledWith({
        data: { organizationId: acme.id, contract, payload: body },
        select: { id: true },
      });
      expect(notices()).toEqual([]);
    },
  );

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
    'notice %i is kept, then sent signed with its notice id, and delivered',
    async (index) => {
      const [contract, give, body] = cases()[index];

      await give();
      await settle();

      expect(hosts.fetch).not.toHaveBeenCalled();
      const kept = only();
      expect(kept).toMatchObject({
        organizationId: acme.id,
        contract,
        status: 'PENDING',
        attempts: 0,
      });
      expect(kept.payload).toEqual(body);

      clock.advance(1_000);
      await worker.runOnce();

      expect(hosts.calls).toHaveLength(1);
      const [call] = hosts.calls;
      expect(call.url).toBe(`https://acme.example.test/helpdesk/${contract}`);
      expect(call.organization).toBe('acme');
      expect(call.body).toEqual({ noticeId: kept.id, ...body });
      expect(
        verifyHostSignature(
          acme.secret,
          call.signature,
          { organization: 'acme', contract, body: call.rawBody },
          Date.now() / 1000,
        ),
      ).toBe(true);
      expect(only()).toMatchObject({
        status: 'DELIVERED',
        attempts: 1,
        deliveredAt: new Date(Date.now()),
        lastFailure: null,
      });
      expect(logged()).toEqual([]);
    },
  );

  describe('a ticket opened', () => {
    it('need not be waited for: it returns while the notice is still being kept', () => {
      vi.spyOn(prisma.helpdeskHostNotice, 'create').mockReturnValueOnce(
        new Promise(() => {}) as never,
      );

      expect(
        team.ticketOpened({ id: 'ticket-1', reference: 1 }),
      ).toBeInstanceOf(Promise);
    });

    it('sends nulls for an id or a number that is not one', async () => {
      team.ticketOpened({ id: 7, reference: '42' });
      await settle();

      expect(only().payload).toEqual({ ticket: { id: null, reference: null } });
    });

    it.each([
      [
        Object.assign(new Error('Invalid value: ada@example.com'), {
          name: 'PrismaClientValidationError',
        }),
        'PrismaClientValidationError',
      ],
      ['ada@example.com', 'unknown'],
    ])(
      'logs a notice that cannot be kept, never throwing at the caller (%#)',
      async (failure, kind) => {
        vi.spyOn(prisma.helpdeskHostNotice, 'create').mockRejectedValueOnce(
          failure,
        );

        await expect(
          team.ticketOpened({ id: 'ticket-1', reference: 1 }),
        ).resolves.toBeUndefined();

        expect(notices()).toEqual([]);
        expect(logged()).toEqual([
          `Host notice team-channel/ticket-opened could not be kept: ${kind}`,
        ]);
      },
    );

    it("rejects when the write fails inside the caller's transaction", async () => {
      const failure = new Error('statement timeout');
      const create = vi.fn().mockRejectedValue(failure);

      await expect(
        team.ticketOpened({ id: 'ticket-1', reference: 1 }, {
          helpdeskHostNotice: { create },
        } as never),
      ).rejects.toBe(failure);

      expect(create).toHaveBeenCalledOnce();
      expect(logged()).toEqual([]);
    });

    it('logs it too when no organization is in scope', async () => {
      const current = vi.spyOn(scope, 'current').mockImplementation(() => {
        throw new Error('no organization');
      });

      await expect(
        team.ticketOpened({ id: 'ticket-1', reference: 1 }),
      ).resolves.toBeUndefined();
      current.mockRestore();

      expect(logged()).toEqual([
        'Host notice team-channel/ticket-opened could not be kept: Error',
      ]);
    });
  });

  it('lets a failure of its own database through for the notices the caller waits for', async () => {
    vi.spyOn(prisma.helpdeskHostNotice, 'create').mockRejectedValueOnce(
      new Error('connection lost'),
    );

    await expect(team.requesterReplied(TICKET)).rejects.toThrow(
      'connection lost',
    );
  });

  it("writes a notice with the caller's transaction when given one", async () => {
    const create = vi.fn().mockResolvedValue({ id: 'notice-1' });

    const id = await outbox.add(
      acme.id,
      NOTICE_CONTRACT.answer,
      { body: 'x' },
      { helpdeskHostNotice: { create } } as never,
    );

    expect(id).toBe('notice-1');
    expect(create).toHaveBeenCalledWith({
      data: {
        organizationId: acme.id,
        contract: 'requester-notifier/answer',
        payload: { body: 'x' },
      },
      select: { id: true },
    });
    expect(notices()).toEqual([]);
  });

  describe('when the host fails', () => {
    it.each([
      ['answers 503', 'status'],
      ['does not answer in time', 'timeout'],
    ])('and %s, the notice is sent again later', async (_how, failure) => {
      if (failure === 'status') hosts.answerWith(acme.baseUrl, 503);
      else hosts.hang = true;
      await notifier.answer(TICKET, 'We fixed it.');

      const before = Date.now();
      await worker.runOnce();

      const row = only();
      expect(row).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastFailure: failure,
        deliveredAt: null,
      });
      const wait = row.nextAttemptAt.getTime() - before;
      expect(wait).toBeGreaterThanOrEqual(NOTICE_RETRY_BASE_MS / 2);
      expect(wait).toBeLessThanOrEqual(NOTICE_RETRY_BASE_MS);
      expect(warnings).toEqual([
        `Host call requester-notifier/answer for organization acme failed: ${failure}`,
      ]);

      // Not sent again before its time.
      clock.advance(wait - 1);
      await worker.runOnce();
      expect(hosts.calls).toHaveLength(1);

      hosts.hang = false;
      hosts.answerWith(acme.baseUrl, 204);
      clock.advance(1);
      await worker.runOnce();

      expect(hosts.calls).toHaveLength(2);
      expect(hosts.calls[1].body.noticeId).toBe(row.id);
      expect(only()).toMatchObject({
        status: 'DELIVERED',
        attempts: 2,
        lastFailure: null,
      });
    });

    it('waits longer after each failure, up to the cap, and gives up after the most attempts', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(1);
      hosts.answerWith(acme.baseUrl, 500);
      await notifier.answer(TICKET, 'We fixed it.');

      const waits: number[] = [];
      while (only().status === 'PENDING') {
        await worker.runOnce();
        const row = only();
        if (row.status !== 'PENDING') break;
        waits.push(row.nextAttemptAt.getTime() - Date.now());
        clock.advance(waits.at(-1) as number);
      }

      expect(hosts.calls).toHaveLength(NOTICE_MAX_ATTEMPTS);
      expect(new Set(hosts.calls.map((call) => call.body.noticeId)).size).toBe(
        1,
      );
      expect(waits).toHaveLength(NOTICE_MAX_ATTEMPTS - 1);
      expect(waits.slice(0, 8)).toEqual([
        30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000,
        3_600_000,
      ]);
      expect(waits.slice(7).every((wait) => wait === NOTICE_RETRY_CAP_MS)).toBe(
        true,
      );
      // Kept for counting, without what it said.
      expect(only()).toMatchObject({
        status: 'FAILED',
        attempts: NOTICE_MAX_ATTEMPTS,
        lastFailure: 'status',
        contract: NOTICE_CONTRACT.answer,
        organizationId: acme.id,
      });
      expect(only().payload).toEqual({});
      expect(logWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        'Host notice requester-notifier/answer for organization acme given up: status',
      ]);

      // A failed notice stays, and is not sent again.
      clock.advance(DAY_MS);
      await worker.runOnce();
      expect(hosts.calls).toHaveLength(NOTICE_MAX_ATTEMPTS);
      expect(only().status).toBe('FAILED');
    });

    it('gives up on a notice whose attempt fails once it is 24 hours old, however few its attempts', async () => {
      hosts.answerWith(acme.baseUrl, 502);
      await notifier.answer(TICKET, 'We fixed it.');
      clock.advance(NOTICE_MAX_AGE_MS - 1);
      // The attempt is taken just before that age and fails at it.
      const endpointOf = endpoints.endpointOf.bind(endpoints);
      vi.spyOn(endpoints, 'endpointOf').mockImplementationOnce(
        async (...args) => {
          clock.advance(1);
          return endpointOf(...args);
        },
      );

      await worker.runOnce();

      expect(hosts.calls).toHaveLength(1);
      expect(only()).toMatchObject({
        status: 'FAILED',
        attempts: 1,
        lastFailure: 'status',
      });
      expect(only().payload).toEqual({});
      expect(logWarn).toHaveBeenCalledWith(
        'Host notice requester-notifier/answer for organization acme given up: status',
      );
    });

    it('keeps sending while the endpoint kept cannot be used, as the operator can fix it', async () => {
      prisma.rows('helpdeskOrganization')[0].hostBaseUrl =
        'http://acme.example.test/helpdesk';
      await notifier.answer(TICKET, 'We fixed it.');

      await worker.runOnce();

      expect(hosts.fetch).not.toHaveBeenCalled();
      expect(only()).toMatchObject({
        status: 'PENDING',
        lastFailure: 'invalid-endpoint',
      });
    });
  });

  describe('a notice 24 hours old', () => {
    it('is never sent: given up unsent as expired, its payload cleared, even with the host back', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      await staffLog.record('agent-1', 'ticket-1', 'Answered');
      await notifier.answer(TICKET, 'Another answer.');
      clock.advance(NOTICE_MAX_AGE_MS);

      await worker.runOnce();
      await worker.runOnce();

      expect(hosts.fetch).not.toHaveBeenCalled();
      for (const row of notices()) {
        expect(row).toMatchObject({
          status: 'FAILED',
          attempts: 0,
          lastFailure: EXPIRED,
          deliveredAt: null,
        });
        expect(row.payload).toEqual({});
      }
      expect(logWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        'Host notice requester-notifier/answer for organization acme given up: expired (2)',
        'Host notice staff-action-log/record for organization acme given up: expired (1)',
      ]);
    });

    it('is still sent a moment before', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      clock.advance(NOTICE_MAX_AGE_MS - 1);

      await worker.runOnce();

      expect(hosts.calls).toHaveLength(1);
      expect(only().status).toBe('DELIVERED');
    });

    it('is never taken by a claim, whether or not it was given up first', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      clock.advance(NOTICE_MAX_AGE_MS);

      expect(await claimNow()).toEqual([]);
      expect(only()).toMatchObject({ status: 'PENDING', attempts: 0 });
    });

    it('is left to the attempt that holds it, and given up once its lease ends', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      clock.advance(NOTICE_MAX_AGE_MS - 1);
      await claimNow();

      clock.advance(1);
      expect(
        await outbox.giveUp(
          new Date(Date.now()),
          new Date(Date.now() - NOTICE_MAX_AGE_MS),
          NOTICE_MAX_ATTEMPTS,
        ),
      ).toEqual([]);
      expect(only().status).toBe('PENDING');

      clock.advance(NOTICE_LEASE_MS);
      await worker.runOnce();
      expect(hosts.fetch).not.toHaveBeenCalled();
      expect(only()).toMatchObject({
        status: 'FAILED',
        attempts: 1,
        lastFailure: EXPIRED,
      });
    });
  });

  describe('a notice whose attempts reached the most', () => {
    it.each([
      ['the failure kind it kept', 'timeout', 'timeout'],
      ['out of attempts, having kept none', null, OUT_OF_ATTEMPTS],
    ])(
      'is never sent again when its last outcome could not be written: given up unsent, with %s, once its lease ends',
      async (_label, kept, failure) => {
        hosts.answerWith(acme.baseUrl, 503);
        await notifier.answer(TICKET, 'We fixed it.');
        Object.assign(only(), {
          attempts: NOTICE_MAX_ATTEMPTS - 1,
          lastFailure: kept,
        });
        // The last attempt fails, and its outcome cannot be written.
        vi.spyOn(outbox, 'stop').mockRejectedValueOnce(
          Object.assign(new Error('x'), {
            name: 'PrismaClientKnownRequestError',
          }),
        );

        await worker.runOnce();
        expect(hosts.calls).toHaveLength(1);
        expect(only()).toMatchObject({
          status: 'PENDING',
          attempts: NOTICE_MAX_ATTEMPTS,
          lastFailure: kept,
        });

        // Left to that attempt while its lease lasts.
        clock.advance(NOTICE_LEASE_MS - 1);
        await worker.runOnce();
        expect(only().status).toBe('PENDING');
        clock.advance(1);
        await worker.runOnce();

        expect(hosts.calls).toHaveLength(1);
        expect(only()).toMatchObject({
          status: 'FAILED',
          attempts: NOTICE_MAX_ATTEMPTS,
          lastFailure: failure,
          deliveredAt: null,
        });
        expect(only().payload).toEqual({});
        expect(logWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
          `Host notice requester-notifier/answer for organization acme given up: ${failure} (1)`,
        ]);
      },
    );

    it('is never taken by a claim, and one with an attempt left still is', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      only().attempts = NOTICE_MAX_ATTEMPTS;

      expect(await claimNow()).toEqual([]);
      expect(only()).toMatchObject({
        status: 'PENDING',
        attempts: NOTICE_MAX_ATTEMPTS,
      });

      only().attempts = NOTICE_MAX_ATTEMPTS - 1;
      expect(await claimNow()).toMatchObject([
        { attempts: NOTICE_MAX_ATTEMPTS },
      ]);
    });

    it('keeps the failure kind it kept even when it is also 24 hours old, and is logged once per kind', async () => {
      await notifier.answer(TICKET, 'Out of attempts and old');
      await notifier.answer(TICKET, 'Old');
      clock.advance(NOTICE_MAX_AGE_MS);
      await notifier.answer(TICKET, 'Out of attempts');
      const [spentAndOld, old, spent] = notices();
      Object.assign(spentAndOld, {
        attempts: NOTICE_MAX_ATTEMPTS,
        lastFailure: 'status',
      });
      Object.assign(old, { attempts: 3, lastFailure: 'timeout' });
      Object.assign(spent, {
        attempts: NOTICE_MAX_ATTEMPTS,
        lastFailure: 'status',
      });

      await worker.runOnce();

      expect(hosts.fetch).not.toHaveBeenCalled();
      expect(notices().map((row) => [row.status, row.lastFailure])).toEqual([
        ['FAILED', 'status'],
        ['FAILED', EXPIRED],
        ['FAILED', 'status'],
      ]);
      expect(logWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        'Host notice requester-notifier/answer for organization acme given up: status (2)',
        'Host notice requester-notifier/answer for organization acme given up: expired (1)',
      ]);
    });
  });

  describe('an attempt that outlives its lease', () => {
    it('sends what the notice said when it took it, even when a newer attempt has cleared it since', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      const run = prisma.$queryRaw.bind(prisma);
      let stalled = false;
      vi.spyOn(prisma, '$queryRaw').mockImplementation(async (query) => {
        const rows = await run(query);
        if (
          !stalled &&
          rows.length > 0 &&
          (query as { sql: string }).sql.includes('SET "attempts"')
        ) {
          stalled = true;
          // Right after its claim the attempt stalls past its lease, and
          // another instance takes the notice again and gives it up.
          clock.advance(NOTICE_LEASE_MS);
          const [newer] = await claimNow();
          await outbox.stop(newer.id, newer.attempts, 'FAILED', 'status');
        }
        return rows;
      });

      await worker.runOnce();

      expect(hosts.calls).toHaveLength(1);
      expect(hosts.calls[0].body).toEqual({
        noticeId: only().id,
        ticket: TICKET,
        body: 'We fixed it.',
      });
      // Its delivery is not written over the newer attempt's outcome.
      expect(only()).toMatchObject({
        status: 'FAILED',
        attempts: 2,
        lastFailure: 'status',
      });
      expect(only().payload).toEqual({});
    });

    /**
     * While this attempt runs, another instance takes the notice again; the
     * attempt then goes on for `lateMs` more.
     */
    const takenAgainDuringTheAttempt = (lateMs = 0) => {
      const endpointOf = endpoints.endpointOf.bind(endpoints);
      vi.spyOn(endpoints, 'endpointOf').mockImplementationOnce(
        async (...args) => {
          clock.advance(NOTICE_LEASE_MS);
          await claimNow();
          clock.advance(lateMs);
          return endpointOf(...args);
        },
      );
    };
    const droppedLine =
      "Host notice requester-notifier/answer for organization acme: a stale attempt's outcome was dropped";

    it.each([
      ['a failure', 0, 0, 'retryAt'],
      // Its failure comes once the notice is 24 hours old: it would stop it.
      ['a last failure', NOTICE_MAX_AGE_MS - NOTICE_LEASE_MS - 1, 1, 'stop'],
    ] as const)(
      'changes nothing with %s, and logs it by contract and organization only',
      async (_label, ageMs, lateMs, outcome) => {
        hosts.answerWith(acme.baseUrl, 503);
        await notifier.answer(TICKET, 'We fixed it.');
        clock.advance(ageMs);
        takenAgainDuringTheAttempt(lateMs);
        const written = vi.spyOn(outbox, outcome);

        await worker.runOnce();

        expect(written).toHaveBeenCalledOnce();
        // As the newer attempt left it: taken, held, its payload kept.
        expect(only()).toMatchObject({
          status: 'PENDING',
          attempts: 2,
          nextAttemptAt: new Date(Date.now() - lateMs + NOTICE_LEASE_MS),
          lastFailure: null,
          payload: { ticket: TICKET, body: 'We fixed it.' },
        });
        expect(logWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
          droppedLine,
        ]);
      },
    );

    it('changes nothing either when the host is gone meanwhile', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      await clearOrganizationHost(db, { organization: 'acme' });
      takenAgainDuringTheAttempt();

      await worker.runOnce();

      expect(only()).toMatchObject({ status: 'PENDING', attempts: 2 });
      expect(logWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        droppedLine,
      ]);
    });

    it("keeps its delivery: the host has the notice's id, and the newer attempt's outcome then changes nothing", async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      takenAgainDuringTheAttempt();

      await worker.runOnce();

      const row = only();
      expect(row).toMatchObject({ status: 'DELIVERED', attempts: 2 });
      const at = new Date(Date.now() + 1_000);
      expect(await outbox.retryAt(row.id, 2, 'status', at)).toBe(false);
      expect(await outbox.stop(row.id, 2, 'FAILED', 'status')).toBe(false);
      await outbox.delivered(row.id, at);
      expect(only()).toMatchObject({
        status: 'DELIVERED',
        deliveredAt: row.deliveredAt,
        lastFailure: null,
      });
      expect(logged()).toEqual([]);
    });
  });

  describe('the waits between attempts', () => {
    it('double from the base, with a random part of each, and stop at the cap', () => {
      expect(retryDelayMs(1, () => 0)).toBe(NOTICE_RETRY_BASE_MS / 2);
      expect(retryDelayMs(1, () => 1)).toBe(NOTICE_RETRY_BASE_MS);
      expect(retryDelayMs(3, () => 0.5)).toBe(90_000);
      for (let attempt = 1; attempt < 40; attempt += 1) {
        // The shortest wait after this attempt is the longest after the one before.
        expect(retryDelayMs(attempt + 1, () => 0)).toBeGreaterThanOrEqual(
          retryDelayMs(attempt, () => 1),
        );
        expect(retryDelayMs(attempt, () => 1)).toBeLessThanOrEqual(
          NOTICE_RETRY_CAP_MS,
        );
      }
      expect(retryDelayMs(40, () => 0)).toBe(NOTICE_RETRY_CAP_MS);
      // Math.random by default.
      expect(retryDelayMs(1)).toBeGreaterThanOrEqual(NOTICE_RETRY_BASE_MS / 2);
    });

    it('hold a notice being sent from other instances well past an attempt', () => {
      expect(NOTICE_LEASE_MS).toBeGreaterThan(10 * HOST_CALL_TIMEOUT_MS);
    });
  });

  it('never sends a delivered notice again', async () => {
    await notifier.answer(TICKET, 'We fixed it.');
    await worker.runOnce();
    expect(only().status).toBe('DELIVERED');

    clock.advance(DAY_MS);
    only().nextAttemptAt = new Date(0);
    await worker.runOnce();
    await worker.runOnce();

    expect(hosts.calls).toHaveLength(1);
  });

  it('holds a notice taken for an attempt until its lease ends, then takes it again', async () => {
    await notifier.answer(TICKET, 'We fixed it.');

    expect(await claimNow()).toHaveLength(1);
    expect(await claimNow()).toEqual([]);

    clock.advance(NOTICE_LEASE_MS - 1);
    expect(await claimNow()).toEqual([]);
    clock.advance(1);
    const [again] = await claimNow();
    expect(again).toEqual({
      id: only().id,
      organizationId: acme.id,
      organization: 'acme',
      contract: 'requester-notifier/answer',
      payload: { ticket: TICKET, body: 'We fixed it.' },
      attempts: 2,
      createdAt: only().createdAt,
    });
  });

  it('takes the earliest due notices first, as many as asked', async () => {
    await staffLog.record('agent-1', 'ticket-1', 'First');
    clock.advance(1_000);
    await staffLog.record('agent-1', 'ticket-2', 'Second');
    clock.advance(1_000);
    await staffLog.record('agent-1', 'ticket-3', 'Third');
    clock.advance(1_000);
    // The first is due last, as if it had failed once.
    notices()[0].nextAttemptAt = new Date(Date.now());

    const taken = await claimNow(2);

    expect(taken.map((notice) => notice.payload.details)).toEqual([
      'Second',
      'Third',
    ]);
    expect(prisma.rawQueries.at(-1)?.sql).toContain('FOR UPDATE SKIP LOCKED');
  });

  describe('for an organization without a host', () => {
    beforeEach(async () => {
      await clearOrganizationHost(db, { organization: 'acme' });
    });

    it('skips the notice at once: never sent, never sent again, nothing logged', async () => {
      await notifier.answer(TICKET, 'We fixed it.');

      await worker.runOnce();
      clock.advance(DAY_MS);
      await worker.runOnce();

      expect(hosts.fetch).not.toHaveBeenCalled();
      // Kept for counting, without what it said.
      expect(only()).toMatchObject({
        status: 'SKIPPED',
        attempts: 1,
        lastFailure: 'not-configured',
        contract: NOTICE_CONTRACT.answer,
        organizationId: acme.id,
      });
      expect(only().payload).toEqual({});
      expect(logged()).toEqual([]);
    });
  });

  describe('with two organizations', () => {
    let globex: { id: string; baseUrl: string; secret: string };

    beforeEach(async () => {
      const { id } = await createOrganization(db, {
        slug: 'globex',
        name: 'Globex',
      });
      const host = await setOrganizationHost(db, loadHostConfig(), {
        organization: 'globex',
        url: 'https://globex.example.test',
      });
      globex = { id, baseUrl: host.baseUrl, secret: host.secret };
      hosts.add(globex.baseUrl, 'globex', globex.secret);
    });

    it("sends each notice only to its own organization's host, signed with its own secret", async () => {
      scope.organizationId = acme.id;
      await notifier.answer(TICKET, 'For Acme');
      scope.organizationId = globex.id;
      await staffLog.record('agent-9', 'ticket-9', 'For Globex');

      await worker.runOnce();

      expect(hosts.calls).toHaveLength(2);
      const toAcme = hosts.calls.find((call) =>
        call.url.startsWith(acme.baseUrl),
      ) as (typeof hosts.calls)[number];
      const toGlobex = hosts.calls.find((call) =>
        call.url.startsWith(globex.baseUrl),
      ) as (typeof hosts.calls)[number];
      expect(toAcme.url).toBe(
        'https://acme.example.test/helpdesk/requester-notifier/answer',
      );
      expect(toAcme.organization).toBe('acme');
      expect(toAcme.body.body).toBe('For Acme');
      expect(toGlobex.url).toBe(
        'https://globex.example.test/staff-action-log/record',
      );
      expect(toGlobex.organization).toBe('globex');
      expect(toGlobex.body.details).toBe('For Globex');
      const now = Date.now() / 1000;
      const asAcme = {
        organization: 'acme',
        contract: 'requester-notifier/answer',
        body: toAcme.rawBody,
      };
      const asGlobex = {
        organization: 'globex',
        contract: 'staff-action-log/record',
        body: toGlobex.rawBody,
      };
      expect(
        verifyHostSignature(acme.secret, toAcme.signature, asAcme, now),
      ).toBe(true);
      expect(
        verifyHostSignature(globex.secret, toGlobex.signature, asGlobex, now),
      ).toBe(true);
      expect(
        verifyHostSignature(globex.secret, toAcme.signature, asAcme, now),
      ).toBe(false);
      expect(
        verifyHostSignature(acme.secret, toGlobex.signature, asGlobex, now),
      ).toBe(false);
      expect(notices().map((row) => row.status)).toEqual([
        'DELIVERED',
        'DELIVERED',
      ]);
    });

    it('keeps sending to one host while the other is down', async () => {
      hosts.answerWith(globex.baseUrl, 503);
      scope.organizationId = acme.id;
      await notifier.answer(TICKET, 'For Acme');
      scope.organizationId = globex.id;
      await notifier.answer(TICKET, 'For Globex');

      await worker.runOnce();

      const byOrganization = Object.fromEntries(
        notices().map((row) => [row.organizationId, row.status]),
      );
      expect(byOrganization).toEqual({
        [acme.id]: 'DELIVERED',
        [globex.id]: 'PENDING',
      });
      expect(warnings).toEqual([
        'Host call requester-notifier/answer for organization globex failed: status',
      ]);
    });
  });

  it('never logs what a notice says, whatever goes wrong', async () => {
    const secret = 'PAYLOAD-MARKER';
    const ticket = { ...TICKET, subject: secret, email: 'marker@example.com' };
    const said = [secret, 'marker@example.com', ticket.replyTo as string];
    hosts.answerWith(acme.baseUrl, 500);
    await notifier.answer(ticket, secret);
    await notifier.remind(ticket, 3);
    await team.requesterReplied(ticket);
    await staffLog.record('agent-1', 'ticket-1', secret);
    // One of them is at its last attempt: it is given up.
    notices()[0].attempts = NOTICE_MAX_ATTEMPTS - 1;
    // One cannot be kept at all.
    vi.spyOn(prisma.helpdeskHostNotice, 'create').mockRejectedValueOnce(
      new Error(`Invalid value ${secret}`),
    );
    team.ticketOpened({ id: 'ticket-1', reference: 42, subject: secret });
    await settle();

    await worker.runOnce();
    hosts.hang = true;
    clock.advance(NOTICE_RETRY_CAP_MS);
    await worker.runOnce();
    // Its own database fails while a notice is recorded as sent.
    hosts.hang = false;
    hosts.answerWith(acme.baseUrl, 204);
    vi.spyOn(outbox, 'delivered').mockRejectedValueOnce(
      new Error(`Could not write ${secret}`),
    );
    clock.advance(NOTICE_RETRY_CAP_MS);
    await worker.runOnce();

    const lines = logged();
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines) {
      for (const part of said) expect(line).not.toContain(part);
    }
    for (const row of notices()) {
      expect([null, 'status', 'timeout']).toContain(row.lastFailure);
    }
  });

  describe('its own database failing', () => {
    it('logs a notice it could not record as sent, and sends it again once its lease ends, with the same id', async () => {
      await notifier.answer(TICKET, 'We fixed it.');
      vi.spyOn(outbox, 'delivered').mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          name: 'PrismaClientKnownRequestError',
        }),
      );

      await worker.runOnce();

      expect(logError).toHaveBeenCalledWith(
        'Host notice requester-notifier/answer for organization acme could not be handled: PrismaClientKnownRequestError',
      );
      expect(only().status).toBe('PENDING');
      clock.advance(NOTICE_LEASE_MS);
      await worker.runOnce();
      expect(hosts.calls).toHaveLength(2);
      expect(hosts.calls[0].body.noticeId).toBe(hosts.calls[1].body.noticeId);
      // Each attempt is signed over a nonce of its own: the host takes the
      // second one as a new call and leaves its notice id to tell the repeat.
      const nonceOf = (signature: string) =>
        /^t=\d+,n=([0-9a-f]{32}),/.exec(signature)?.[1];
      expect(nonceOf(hosts.calls[0].signature)).toBeDefined();
      expect(nonceOf(hosts.calls[1].signature)).toBeDefined();
      expect(nonceOf(hosts.calls[0].signature)).not.toBe(
        nonceOf(hosts.calls[1].signature),
      );
      expect(only().status).toBe('DELIVERED');
    });
  });

  describe('retention', () => {
    it('deletes delivered notices after 7 days and failed or skipped ones after 30, never pending ones', async () => {
      const now = Date.now();
      const make = async (status: string, ageMs: number) => {
        await outbox.add(acme.id, NOTICE_CONTRACT.answer, { status, ageMs });
        Object.assign(notices().at(-1) as Row, {
          status,
          createdAt: new Date(now - ageMs),
          nextAttemptAt: new Date(now + DAY_MS),
        });
      };
      await make('DELIVERED', DELIVERED_RETENTION_MS + 1);
      await make('DELIVERED', DELIVERED_RETENTION_MS - 1);
      await make('FAILED', UNSENT_RETENTION_MS + 1);
      await make('SKIPPED', UNSENT_RETENTION_MS + 1);
      await make('FAILED', UNSENT_RETENTION_MS - 1);
      await make('PENDING', UNSENT_RETENTION_MS * 2);

      await worker.runOnce();

      expect(
        notices().map((row) => [row.payload.status, row.payload.ageMs]),
      ).toEqual([
        ['DELIVERED', DELIVERED_RETENTION_MS - 1],
        ['FAILED', UNSENT_RETENTION_MS - 1],
        ['PENDING', UNSENT_RETENTION_MS * 2],
      ]);
    });

    it('looks for them once an hour', async () => {
      const purge = vi.spyOn(outbox, 'purge');

      await worker.runOnce();
      await worker.runOnce();
      clock.advance(NOTICE_PURGE_EVERY_MS - 1);
      await worker.runOnce();
      expect(purge).toHaveBeenCalledTimes(1);

      clock.advance(1);
      await worker.runOnce();
      expect(purge).toHaveBeenCalledTimes(2);
    });
  });

  describe('the worker in the process', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    });

    it('looks at the outbox every few seconds while the module runs, and stops with it', async () => {
      worker.onModuleInit();
      await notifier.answer(TICKET, 'We fixed it.');

      await vi.advanceTimersByTimeAsync(NOTICE_POLL_MS - 1);
      expect(hosts.fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(only().status).toBe('DELIVERED'));

      await notifier.answer(TICKET, 'Another one.');
      await vi.advanceTimersByTimeAsync(NOTICE_POLL_MS);
      await vi.waitFor(() => expect(hosts.calls).toHaveLength(2));

      await worker.onModuleDestroy();
      await notifier.answer(TICKET, 'After the stop.');
      await vi.advanceTimersByTimeAsync(NOTICE_POLL_MS * 10);
      expect(hosts.calls).toHaveLength(2);
    });

    it('waits for the look in progress when it stops', async () => {
      let release: () => void = () => {};
      vi.spyOn(outbox, 'claim').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve([]);
          }),
      );
      worker.onModuleInit();
      await vi.advanceTimersByTimeAsync(NOTICE_POLL_MS);

      let stopped = false;
      const stopping = worker.onModuleDestroy().then(() => {
        stopped = true;
      });
      await settle();
      expect(stopped).toBe(false);
      release();
      await stopping;
      expect(stopped).toBe(true);
    });

    it.each([
      [
        Object.assign(new Error('secret value'), {
          name: 'PrismaClientInitializationError',
        }),
        'PrismaClientInitializationError',
      ],
      ['secret value', 'unknown'],
    ])(
      'logs a look that fails, by its kind only, and looks again (%#)',
      async (failure, kind) => {
        vi.spyOn(outbox, 'claim').mockRejectedValueOnce(failure);
        worker.onModuleInit();
        await notifier.answer(TICKET, 'We fixed it.');

        await vi.advanceTimersByTimeAsync(NOTICE_POLL_MS);
        await vi.waitFor(() =>
          expect(logError).toHaveBeenCalledWith(
            `Host notices could not be looked at: ${kind}`,
          ),
        );
        await vi.advanceTimersByTimeAsync(NOTICE_POLL_MS);
        await vi.waitFor(() => expect(only().status).toBe('DELIVERED'));
      },
    );
  });
});

describe('the tables of the raw statements', () => {
  it('are named in the schema the address names, quoted', () => {
    expect(tableIn(undefined, 'helpdesk_host_notices').sql).toBe(
      '"helpdesk_host_notices"',
    );
    expect(tableIn('helpdesk', 'helpdesk_organizations').sql).toBe(
      '"helpdesk"."helpdesk_organizations"',
    );
    expect(tableIn('we"ird', 'a"b').sql).toBe('"we""ird"."a""b"');
  });
});
