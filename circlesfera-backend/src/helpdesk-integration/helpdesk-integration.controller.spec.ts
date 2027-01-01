import 'reflect-metadata';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Controller,
  type INestApplication,
  Logger,
  Post,
  ValidationPipe,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { useBodyParsers } from '../common/config/body-parsers.config.js';
import {
  doubleCsrfProtection,
  HELPDESK_HOST_CSRF_EXEMPT_PATHS,
  isCsrfExempt,
} from '../common/config/csrf.config.js';
import { useHelpdeskHostGate } from '../common/config/helpdesk-host-gate.js';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { signAsHelpdesk } from '../common/testing/helpdesk-host-signing.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import {
  ACCOUNT_CARD_PROVIDER,
  AGENT_DIRECTORY,
  HANDOVER_GATEWAY,
  REQUESTER_DIRECTORY,
  REQUESTER_NOTIFIER,
  SERVICE_LEVEL_PROVIDER,
  STAFF_ACTION_LOG,
} from '../helpdesk/helpdesk-host.contracts.js';
import {
  CircleSferaTeamChannel,
  TeamAlertNotDelivered,
} from '../helpdesk-host/circlesfera-helpdesk-host.js';
import {
  HELPDESK_HOST_PATHS,
  HOST_CONTRACT_PATHS,
  HOST_NOTICE_CONTRACT,
} from './helpdesk-host-paths.js';
import {
  HELPDESK_HOST_THROTTLE,
  HelpdeskIntegrationController,
} from './helpdesk-integration.controller.js';
import { HelpdeskHostFailure } from './host-failure-report.js';
import {
  HostNoticeOnce,
  NOTICE_DONE,
  noticeKey,
  RELEASE_NOTICE_HOLD_SCRIPT,
} from './host-notice-once.js';
import { HostRefusalLog } from './host-refusal-log.js';
import {
  HelpdeskHostSignatureGuard,
  SEEN_NONCE_SECONDS,
  seenNonceKey,
} from './host-signature.guard.js';

const mockSentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/nestjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nestjs')>()),
  captureException: mockSentry.captureException,
}));

const SECRET = 'circlesfera-host-signing-secret-for-tests-01';
const ORGANIZATION = 'circlesfera';
const NOTICE_ID = '0b9a4c1e-6f1d-4a2b-9c3d-5e6f7a8b9c0d';

const TICKET = {
  id: 'ticket-1',
  reference: 1042,
  subject: 'Cannot upload a video',
  email: 'ana@example.com',
  requesterRef: 'user-1',
  locale: null,
  replyTo: 'reply+abc@help.example.com',
};

// What the Help Desk sends to each contract, as its README writes it.
const BODIES: Record<string, object> = {
  'requester-directory/describe': { requesterRefs: ['user-1', 'user-9'] },
  'agent-directory/describe': { agentRefs: ['admin-1'] },
  'agent-directory/assignable': {},
  'service-level/level-of': { requesterRef: 'user-1' },
  'account-card': { requesterRef: 'user-1' },
  'handover/open': {
    ticket: {
      id: 'ticket-1',
      requesterRef: 'user-1',
      subject: 'Harassment',
      message: 'Someone keeps writing to me.',
    },
  },
  'handover/withdraw': { caseRef: 'report-1' },
  'handover/cases': { caseRefs: ['report-1', 'report-9'] },
  'requester-notifier/answer': {
    noticeId: NOTICE_ID,
    ticket: TICKET,
    body: 'Try again now, it works.',
  },
  'requester-notifier/remind': {
    noticeId: NOTICE_ID,
    ticket: TICKET,
    solvedInDays: 3,
  },
  'requester-notifier/unmatched-sender': {
    noticeId: NOTICE_ID,
    address: 'someone@example.com',
  },
  'team-channel/ticket-opened': {
    noticeId: NOTICE_ID,
    ticket: { id: 'ticket-1', reference: 1042 },
  },
  'team-channel/requester-replied': { noticeId: NOTICE_ID, ticket: TICKET },
  'team-channel/email-in-trouble': {
    noticeId: NOTICE_ID,
    trouble: { noTicket: 2, senderMismatch: 1, stuck: 0 },
  },
  'staff-action-log/record': {
    noticeId: NOTICE_ID,
    agentRef: 'admin-1',
    targetId: 'ticket-1',
    details: 'Closed the ticket',
    target: 'ticket',
  },
};

// A route the write protection covers, to show it is on in this app.
@Controller('other')
class OtherController {
  @Post()
  write() {
    return { written: true };
  }
}

const implementations = () => ({
  requesters: { describe: vi.fn() },
  agents: { describe: vi.fn(), assignable: vi.fn() },
  serviceLevel: { levelOf: vi.fn() },
  accountCards: { accountCard: vi.fn() },
  handover: { open: vi.fn(), withdraw: vi.fn(), cases: vi.fn() },
  notifier: {
    answer: vi.fn(),
    remind: vi.fn(),
    unmatchedSender: vi.fn(),
    guestReceived: vi.fn(),
  },
  // The team's alerts that wait for Slack, as the routes use them.
  team: {
    ticketOpenedDelivered: vi.fn(),
    requesterRepliedDelivered: vi.fn(),
    emailInTroubleDelivered: vi.fn(),
  },
  staffLog: { record: vi.fn() },
});

/**
 * The emails' scope in which a send that cannot be queued fails; `inside`
 * says whether the code running now runs in it.
 */
function emailScope() {
  const scope = {
    inside: false,
    failingWhenUnqueued: vi.fn(async (act: () => Promise<unknown>) => {
      scope.inside = true;
      try {
        return await act();
      } finally {
        scope.inside = false;
      }
    }),
  };
  return scope;
}

/**
 * The controller in an application booted as main.ts boots the server:
 * Nest's parsers on, then the application's own (which keep the raw bytes),
 * the /api/v1 prefix, the write protection as main.ts applies it, the
 * application's ValidationPipe and its throttler.
 */
async function bootApp(
  settings: Record<string, string | undefined>,
  redis: FakeRedis,
  impl: ReturnType<typeof implementations>,
  email: ReturnType<typeof emailScope> = emailScope(),
  // Off only to show the routes' guard keeps its own check.
  gate = true,
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot({
        throttlers: [
          { name: 'short', ttl: 1000, limit: 100 },
          { name: 'medium', ttl: 60_000, limit: 1000 },
          { name: 'long', ttl: 3_600_000, limit: 5000 },
        ],
      }),
    ],
    controllers: [HelpdeskIntegrationController, OtherController],
    providers: [
      HelpdeskHostSignatureGuard,
      HostNoticeOnce,
      HostRefusalLog,
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: ConfigService, useValue: { get: (k: string) => settings[k] } },
      { provide: REQUESTER_DIRECTORY, useValue: impl.requesters },
      { provide: AGENT_DIRECTORY, useValue: impl.agents },
      { provide: SERVICE_LEVEL_PROVIDER, useValue: impl.serviceLevel },
      { provide: ACCOUNT_CARD_PROVIDER, useValue: impl.accountCards },
      { provide: HANDOVER_GATEWAY, useValue: impl.handover },
      { provide: REQUESTER_NOTIFIER, useValue: impl.notifier },
      { provide: CircleSferaTeamChannel, useValue: impl.team },
      { provide: EmailDeliveryService, useValue: email },
      { provide: STAFF_ACTION_LOG, useValue: impl.staffLog },
      {
        provide: APP_PIPE,
        useValue: new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({
    bodyParser: true,
    rawBody: true,
  });
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  app.use((req: Request, res: Response, next: NextFunction) => {
    const path = (req.originalUrl || req.path || '').split('?')[0];
    const normalized = path.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
    if (isCsrfExempt(normalized)) next();
    else doubleCsrfProtection(req, res, next);
  });
  if (gate) {
    useHelpdeskHostGate(app, { get: (key: string) => settings[key] } as never);
  }
  useBodyParsers(app);
  await app.init();
  return app;
}

describe('CircleSfera answering the Help Desk as its host', () => {
  const settings: Record<string, string | undefined> = {};
  const redis = new FakeRedis();
  // What the release script does, in the fake's commands; the script runs
  // on real Redis in test/helpdesk-host-notice-hold.e2e-spec.ts.
  redis.defineScript(RELEASE_NOTICE_HOLD_SCRIPT, async ([key], [hold]) =>
    (await redis.get(key)) === hold ? redis.del(key) : 0,
  );
  const impl = implementations();
  const email = emailScope();
  let app: INestApplication;
  const now = () => Date.now() / 1000;

  type Options = {
    secrets?: string | string[];
    organization?: string;
    signedOrganization?: string;
    signedContract?: string;
    /** Seconds from now the call is signed at. */
    offset?: number;
    /** The nonce signed over; a new random one when left out. */
    nonce?: string;
    header?: string;
    /** Changes the header after it is signed. */
    mangle?: (header: string) => string;
    sentBody?: string;
  };

  const call = (
    contract: string,
    payload: object | string,
    o: Options = {},
  ) => {
    const body =
      typeof payload === 'string' ? payload : JSON.stringify(payload);
    const signed =
      o.header ??
      signAsHelpdesk(
        o.secrets ?? SECRET,
        {
          organization: o.signedOrganization ?? ORGANIZATION,
          contract: o.signedContract ?? contract,
          body,
        },
        now() + (o.offset ?? 0),
        o.nonce,
      );
    const header = o.mangle ? o.mangle(signed) : signed;
    let req = request(app.getHttpServer())
      .post(`/api/v1/helpdesk-host/${contract}`)
      .set('content-type', 'application/json');
    if (o.organization !== '') {
      req = req.set('X-Helpdesk-Organization', o.organization ?? ORGANIZATION);
    }
    if (header !== '') req = req.set('X-Helpdesk-Signature', header);
    return req.send(o.sentBody ?? body);
  };

  const calledImplementations = () =>
    Object.values(impl)
      .flatMap((group) => Object.values(group))
      .filter((fn) => fn.mock.calls.length > 0);

  // The refusals counted so far are written first, as the end of their
  // minute would write them.
  const warnLines = () => {
    app.get(HostRefusalLog).flush();
    return vi.mocked(Logger.prototype.warn).mock.calls.map((c) => String(c[0]));
  };

  beforeAll(async () => {
    app = await bootApp(settings, redis, impl, email);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    // Each test counts its own refusals.
    app.get(HostRefusalLog).flush();
    vi.clearAllMocks();
    for (const fn of Object.values(impl).flatMap((g) => Object.values(g))) {
      fn.mockReset();
    }
    // Each test starts with no nonce taken.
    for (const key of redis.keys()) await redis.del(key);
    redis.failing = false;
    settings.HELPDESK_HOST_SIGNING_SECRET = SECRET;
    settings.HELPDESK_HOST_ORGANIZATION = undefined;
    impl.requesters.describe.mockResolvedValue(new Map());
    impl.agents.describe.mockResolvedValue(new Map());
    impl.agents.assignable.mockResolvedValue([]);
    impl.serviceLevel.levelOf.mockResolvedValue('STANDARD');
    impl.accountCards.accountCard.mockResolvedValue(null);
    impl.handover.open.mockResolvedValue(null);
    impl.handover.withdraw.mockResolvedValue(undefined);
    impl.handover.cases.mockResolvedValue(new Map());
    impl.notifier.answer.mockResolvedValue(undefined);
    impl.notifier.remind.mockResolvedValue(undefined);
    impl.notifier.unmatchedSender.mockResolvedValue(undefined);
    impl.team.ticketOpenedDelivered.mockResolvedValue(undefined);
    impl.team.requesterRepliedDelivered.mockResolvedValue(undefined);
    impl.team.emailInTroubleDelivered.mockResolvedValue(undefined);
    impl.staffLog.record.mockResolvedValue(undefined);
  });

  it('has one route per contract of the README, and no other', () => {
    const proto = HelpdeskIntegrationController.prototype as unknown as Record<
      string,
      object
    >;
    const routes = Object.getOwnPropertyNames(proto)
      .filter(
        (name) =>
          name !== 'constructor' &&
          Reflect.getMetadata(METHOD_METADATA, proto[name]) !== undefined,
      )
      .map((name) => Reflect.getMetadata(PATH_METADATA, proto[name]));
    expect(routes.sort()).toEqual([...HOST_CONTRACT_PATHS].sort());
    expect(Object.keys(BODIES).sort()).toEqual([...HOST_CONTRACT_PATHS].sort());
  });

  it('is left out of the write protection at exactly the paths of its routes', () => {
    expect([...HELPDESK_HOST_CSRF_EXEMPT_PATHS].sort()).toEqual(
      [...HELPDESK_HOST_PATHS].sort(),
    );
    for (const path of HELPDESK_HOST_PATHS) {
      expect(isCsrfExempt(path)).toBe(true);
    }
  });

  describe('without the signing secret', () => {
    it.each([...HOST_CONTRACT_PATHS])(
      'answers 404 at %s, even to a well signed call, and does nothing',
      async (contract) => {
        for (const unset of [undefined, '', '   ']) {
          settings.HELPDESK_HOST_SIGNING_SECRET = unset;
          await call(contract, BODIES[contract]).expect(404);
        }
        expect(calledImplementations()).toEqual([]);
        expect(redis.keys()).toEqual([]);
      },
    );

    it('answers 404 before it reads the body: a bad body is not a 400', async () => {
      settings.HELPDESK_HOST_SIGNING_SECRET = undefined;
      await call('service-level/level-of', { wrong: true }).expect(404);
    });

    it('answers 404 before any parser reads the body: broken JSON is not a 400', async () => {
      settings.HELPDESK_HOST_SIGNING_SECRET = undefined;
      const post = (path: string, body: string) =>
        request(app.getHttpServer())
          .post(path)
          .set('content-type', 'application/json')
          .send(body);

      for (const route of HOST_CONTRACT_PATHS) {
        const path = `/api/v1/helpdesk-host/${route}`;
        await post(path, '{"not json').expect(404);
        // Written the way the paths are normalized for the write protection.
        await post(`/api/v1//helpdesk-host/${route}/`, '{"x').expect(404);
      }
    });

    it('answers 404 while the body is still on its way: a large body is never waited for', async () => {
      const own = await bootApp({}, new FakeRedis(), implementations());
      const server = own.getHttpServer() as Server;
      await new Promise<void>((resolve) => server.listen(0, resolve));
      try {
        const { port } = server.address() as AddressInfo;
        // 3 MiB announced, over the parsers' 2 MiB, and only a few bytes
        // sent: a parser would wait for the rest, or answer 413.
        const status = await new Promise<number>((resolve, reject) => {
          const req = httpRequest(
            {
              port,
              method: 'POST',
              path: '/api/v1/helpdesk-host/service-level/level-of',
              headers: {
                'content-type': 'application/json',
                'content-length': String(3 * 1024 * 1024),
              },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
              req.destroy();
            },
          );
          req.on('error', reject);
          req.write('{"padding":"');
        });

        expect(status).toBe(404);
      } finally {
        await own.close();
      }
    });

    it('leaves every other path, and the routes once the secret is set, to what comes next', async () => {
      const post = (path: string) =>
        request(app.getHttpServer())
          .post(path)
          .set('content-type', 'application/json')
          .send('{"not json');

      settings.HELPDESK_HOST_SIGNING_SECRET = undefined;
      // Not one of the routes: the write protection answers, not the gate.
      await post('/api/v1/helpdesk-host/service-level/level-of-x').expect(403);
      await post('/api/v1/other').expect(403);

      // The secret set: the parser reads the body and refuses it.
      settings.HELPDESK_HOST_SIGNING_SECRET = SECRET;
      await post('/api/v1/helpdesk-host/service-level/level-of').expect(400);
    });

    it('keeps the routes guard check without it: 404, and nothing runs', async () => {
      const bare = await bootApp(
        { HELPDESK_HOST_SIGNING_SECRET: undefined },
        new FakeRedis(),
        impl,
        emailScope(),
        false,
      );
      try {
        await request(bare.getHttpServer())
          .post('/api/v1/helpdesk-host/service-level/level-of')
          .set('content-type', 'application/json')
          .send(JSON.stringify(BODIES['service-level/level-of']))
          .expect(404);
        expect(calledImplementations()).toEqual([]);
      } finally {
        await bare.close();
      }
    });
  });

  describe('the answer of each contract, in the shape the Help Desk reads', () => {
    it('requester-directory/describe: the requesters it knows, with the fields of the contract only', async () => {
      impl.requesters.describe.mockResolvedValue(
        new Map([
          [
            'user-1',
            {
              id: 'user-1',
              email: 'ana@example.com',
              isActive: true,
              profile: {
                username: 'ana',
                avatar: null,
                fullName: 'Ana',
                bio: 'kept out',
              },
            },
          ],
          ['user-2', { id: 'user-2', email: 'bo@example.com', profile: null }],
          [
            'user-3',
            {
              id: 'user-3',
              email: 'cy@example.com',
              profile: { username: 'cy', avatar: 'a.jpg' },
            },
          ],
        ]),
      );

      const res = await call('requester-directory/describe', {
        requesterRefs: ['user-1', 'user-2', 'user-3', 'user-9'],
      }).expect(200);

      expect(impl.requesters.describe).toHaveBeenCalledWith([
        'user-1',
        'user-2',
        'user-3',
        'user-9',
      ]);
      expect(res.body).toEqual({
        requesters: {
          'user-1': {
            id: 'user-1',
            email: 'ana@example.com',
            profile: { username: 'ana', avatar: null, fullName: 'Ana' },
          },
          'user-2': { id: 'user-2', email: 'bo@example.com', profile: null },
          'user-3': {
            id: 'user-3',
            email: 'cy@example.com',
            profile: { username: 'cy', avatar: 'a.jpg' },
          },
        },
      });
    });

    it('agent-directory/describe: each name by its reference', async () => {
      impl.agents.describe.mockResolvedValue(new Map([['admin-1', 'Ada']]));

      const res = await call(
        'agent-directory/describe',
        BODIES['agent-directory/describe'],
      ).expect(200);

      expect(impl.agents.describe).toHaveBeenCalledWith(['admin-1']);
      expect(res.body).toEqual({ agents: { 'admin-1': 'Ada' } });
    });

    it('agent-directory/assignable: the list, and nothing taken in the body', async () => {
      impl.agents.assignable.mockResolvedValue([
        { ref: 'admin-1', name: 'Ada', email: 'kept-out@example.com' },
      ]);

      const res = await call('agent-directory/assignable', {}).expect(200);

      expect(res.body).toEqual({ agents: [{ ref: 'admin-1', name: 'Ada' }] });
      await call('agent-directory/assignable', { anything: 1 }).expect(400);
    });

    it('service-level/level-of: the level of the requester', async () => {
      impl.serviceLevel.levelOf.mockResolvedValue('PRIORITY');

      const res = await call('service-level/level-of', {
        requesterRef: 'user-1',
      }).expect(200);

      expect(impl.serviceLevel.levelOf).toHaveBeenCalledWith('user-1');
      expect(res.body).toEqual({ level: 'PRIORITY' });
    });

    it('account-card: the card, or null for a requester CircleSfera does not know', async () => {
      impl.accountCards.accountCard.mockResolvedValueOnce({
        userId: 'user-1',
        plan: null,
      });

      const known = await call('account-card', { requesterRef: 'user-1' });
      const unknown = await call('account-card', { requesterRef: 'user-9' });

      expect(known.status).toBe(200);
      expect(known.body).toEqual({ card: { userId: 'user-1', plan: null } });
      expect(unknown.body).toEqual({ card: null });
      expect(impl.accountCards.accountCard).toHaveBeenNthCalledWith(
        2,
        'user-9',
      );
    });

    it('handover/open: the case opened, or null when the requester is gone', async () => {
      impl.handover.open.mockResolvedValueOnce({ caseRef: 'report-1' });

      const opened = await call('handover/open', BODIES['handover/open']);
      const none = await call('handover/open', {
        ticket: { id: 't-2', requesterRef: null, subject: 's', message: 'm' },
      });

      expect(opened.status).toBe(200);
      expect(opened.body).toEqual({ caseRef: 'report-1' });
      expect(none.body).toEqual({ caseRef: null });
      expect(impl.handover.open).toHaveBeenNthCalledWith(1, {
        id: 'ticket-1',
        requesterRef: 'user-1',
        subject: 'Harassment',
        message: 'Someone keeps writing to me.',
      });
      expect(impl.handover.open).toHaveBeenNthCalledWith(2, {
        id: 't-2',
        requesterRef: null,
        subject: 's',
        message: 'm',
      });
    });

    it('handover/withdraw: a JSON object', async () => {
      const res = await call('handover/withdraw', {
        caseRef: 'report-1',
      }).expect(200);

      expect(impl.handover.withdraw).toHaveBeenCalledWith('report-1');
      expect(res.body).toEqual({});
    });

    it('handover/cases: where each case it knows stands', async () => {
      impl.handover.cases.mockResolvedValue(
        new Map([
          ['report-1', { id: 'report-1', status: 'PENDING', pending: true }],
        ]),
      );

      const res = await call('handover/cases', BODIES['handover/cases']).expect(
        200,
      );

      expect(impl.handover.cases).toHaveBeenCalledWith([
        'report-1',
        'report-9',
      ]);
      expect(res.body).toEqual({
        cases: {
          'report-1': { id: 'report-1', status: 'PENDING', pending: true },
        },
      });
    });

    it.each([
      [
        'requester-notifier/answer',
        () => impl.notifier.answer,
        [TICKET, 'Try again now, it works.'],
      ],
      ['requester-notifier/remind', () => impl.notifier.remind, [TICKET, 3]],
      [
        'requester-notifier/unmatched-sender',
        () => impl.notifier.unmatchedSender,
        ['someone@example.com'],
      ],
      [
        'team-channel/ticket-opened',
        () => impl.team.ticketOpenedDelivered,
        [{ id: 'ticket-1', reference: 1042 }],
      ],
      [
        'team-channel/requester-replied',
        () => impl.team.requesterRepliedDelivered,
        [TICKET],
      ],
      [
        'team-channel/email-in-trouble',
        () => impl.team.emailInTroubleDelivered,
        [{ noTicket: 2, senderMismatch: 1, stuck: 0 }],
      ],
      [
        'staff-action-log/record',
        () => impl.staffLog.record,
        ['admin-1', 'ticket-1', 'Closed the ticket', 'ticket'],
      ],
    ])('%s: acts and answers 2xx', async (contract, target, args) => {
      const res = await call(contract, BODIES[contract]);

      expect(res.status).toBe(204);
      expect(target()).toHaveBeenCalledTimes(1);
      expect(target()).toHaveBeenCalledWith(...args);
      expect(calledImplementations()).toEqual([target()]);
      expect(await redis.get(noticeKey(NOTICE_ID))).toBe(NOTICE_DONE);
    });

    it.each([
      ['en', 'en'],
      ['es', 'es'],
      ['en-GB', 'en'],
      ['ES_419', 'es'],
      // A language CircleSfera does not write in: its default one.
      ['fr', 'es'],
      [null, null],
      [undefined, null],
      // No tag it can read: the default language, never a refusal that
      // would leave the requester without the answer.
      ['', null],
      ['english', null],
      ['en GB', null],
      ['<b>', null],
      [`en-${'a'.repeat(9)}`, null],
      ['en-US-u-ca-gregory', null],
      ['e'.repeat(200), null],
    ])(
      'passes the language %s of a request sent without an account to the notifier as %s',
      async (sent, passed) => {
        const guest = { ...TICKET, requesterRef: null, locale: sent };

        await call('requester-notifier/answer', {
          noticeId: NOTICE_ID,
          ticket: guest,
          body: 'Done.',
        }).expect(204);
        await call('requester-notifier/remind', {
          noticeId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
          ticket: guest,
          solvedInDays: 3,
        }).expect(204);

        const expected = { ...guest, locale: passed };
        expect(impl.notifier.answer).toHaveBeenCalledWith(expected, 'Done.');
        expect(impl.notifier.remind).toHaveBeenCalledWith(expected, 3);
      },
    );

    it('team-channel/ticket-opened: takes an id and a number that are unknown', async () => {
      await call('team-channel/ticket-opened', {
        noticeId: NOTICE_ID,
        ticket: { id: null, reference: null },
      }).expect(204);

      expect(impl.team.ticketOpenedDelivered).toHaveBeenCalledWith({
        id: null,
        reference: null,
      });
    });

    it.each([
      ['requester-notifier/answer', () => impl.notifier.answer],
      ['requester-notifier/remind', () => impl.notifier.remind],
      [
        'requester-notifier/unmatched-sender',
        () => impl.notifier.unmatchedSender,
      ],
    ])(
      '%s: sends its email where a failure to queue it fails the notice: 503, not recorded, acted on when sent again',
      async (contract, target) => {
        // The notifier's email could not be queued, and in the scope the
        // routes give it, that is a failure.
        target().mockImplementationOnce(async () => {
          if (email.inside) throw new Error('Redis unreachable');
        });

        await call(contract, BODIES[contract]).expect(503);
        expect(await redis.get(noticeKey(NOTICE_ID))).toBeNull();
        await call(contract, BODIES[contract], { offset: -30 }).expect(204);

        expect(target()).toHaveBeenCalledTimes(2);
        expect(email.failingWhenUnqueued).toHaveBeenCalledTimes(2);
      },
    );

    it.each([
      ['team-channel/ticket-opened', () => impl.team.ticketOpenedDelivered],
      [
        'team-channel/requester-replied',
        () => impl.team.requesterRepliedDelivered,
      ],
      [
        'team-channel/email-in-trouble',
        () => impl.team.emailInTroubleDelivered,
      ],
    ])(
      '%s: an alert that did not reach Slack fails the notice: 503, not recorded, sent when it comes again',
      async (contract, target) => {
        target().mockRejectedValueOnce(new TeamAlertNotDelivered());

        await call(contract, BODIES[contract]).expect(503);
        expect(await redis.get(noticeKey(NOTICE_ID))).toBeNull();
        expect(mockSentry.captureException.mock.calls[0][0]).toMatchObject({
          errorName: 'TeamAlertNotDelivered',
        });
        await call(contract, BODIES[contract], { offset: -30 }).expect(204);

        expect(target()).toHaveBeenCalledTimes(2);
      },
    );

    it('answers 503 when an implementation fails, and logs the contract and the kind of error only', async () => {
      impl.serviceLevel.levelOf.mockRejectedValue(
        new Error('lookup of user-1 ana@example.com failed'),
      );

      await call('service-level/level-of', { requesterRef: 'user-1' }).expect(
        503,
      );

      expect(warnLines()).toEqual([
        'Help Desk call to service-level/level-of failed: Error',
      ]);
    });

    it('sends a failure to the error tracker with the contract and the kind of error, nothing the error said', async () => {
      impl.accountCards.accountCard.mockRejectedValue(
        new RangeError('card of user-1 ana@example.com failed'),
      );

      await call('account-card', { requesterRef: 'user-1' }).expect(503);

      expect(mockSentry.captureException).toHaveBeenCalledTimes(1);
      const [reported, context] = mockSentry.captureException.mock.calls[0];
      expect(reported).toBeInstanceOf(HelpdeskHostFailure);
      expect(reported).toMatchObject({
        message: 'Help Desk call account-card failed: RangeError',
        what: 'call',
        contract: 'account-card',
        errorName: 'RangeError',
      });
      expect(context).toEqual({
        tags: { area: 'helpdesk-host', contract: 'account-card' },
        fingerprint: [
          'helpdesk-host-failure',
          'call',
          'account-card',
          'RangeError',
        ],
      });
      expect(JSON.stringify([reported, context, reported.stack])).not.toMatch(
        /ana@example\.com|user-1/,
      );
    });

    it('sends to the error tracker a failed notice, and nothing for a refused, invalid or answered call', async () => {
      await call('service-level/level-of', { requesterRef: 'user-1' }).expect(
        200,
      );
      await call('service-level/level-of', { requesterRef: '' }).expect(400);
      await call('service-level/level-of', {}, { header: '' }).expect(401);
      expect(mockSentry.captureException).not.toHaveBeenCalled();

      impl.notifier.answer.mockRejectedValue(new Error('down for ana'));
      await call(HOST_NOTICE_CONTRACT.answer, {
        noticeId: NOTICE_ID,
        ticket: TICKET,
        body: 'x',
      }).expect(503);

      expect(mockSentry.captureException).toHaveBeenCalledTimes(1);
      expect(mockSentry.captureException.mock.calls[0][0]).toMatchObject({
        message: 'Help Desk notice requester-notifier/answer failed: Error',
      });
    });
  });

  describe('the body of each call, checked before anything runs', () => {
    it.each([
      ['requester-directory/describe', { requesterRefs: 'user-1' }],
      ['requester-directory/describe', { requesterRefs: [1] }],
      ['requester-directory/describe', { requesterRefs: [''] }],
      [
        'requester-directory/describe',
        { requesterRefs: Array.from({ length: 1001 }, (_, n) => `u-${n}`) },
      ],
      ['requester-directory/describe', { requesterRefs: [], extra: 1 }],
      ['agent-directory/describe', {}],
      ['service-level/level-of', { requesterRef: '' }],
      ['account-card', { requesterRef: 7 }],
      ['handover/open', { ticket: { id: 't', subject: 's', message: 'm' } }],
      ['handover/open', { ticket: 'x' }],
      ['handover/withdraw', {}],
      ['handover/cases', { caseRefs: null }],
      [
        'requester-notifier/answer',
        { noticeId: 'not-a-uuid', ticket: TICKET, body: 'x' },
      ],
      [
        'requester-notifier/answer',
        {
          noticeId: NOTICE_ID,
          ticket: { ...TICKET, reference: '1' },
          body: 'x',
        },
      ],
      [
        'requester-notifier/answer',
        {
          noticeId: NOTICE_ID,
          ticket: { ...TICKET, password: 'x' },
          body: 'x',
        },
      ],
      [
        'requester-notifier/remind',
        { noticeId: NOTICE_ID, ticket: TICKET, solvedInDays: 1.5 },
      ],
      ['requester-notifier/unmatched-sender', { noticeId: NOTICE_ID }],
      ...[7, true, ['es'], { tag: 'es' }].map(
        (locale) =>
          [
            'requester-notifier/remind',
            {
              noticeId: NOTICE_ID,
              ticket: { ...TICKET, locale },
              solvedInDays: 3,
            },
          ] as [string, object],
      ),
      [
        'team-channel/ticket-opened',
        { noticeId: NOTICE_ID, ticket: { id: 'x' } },
      ],
      [
        'team-channel/email-in-trouble',
        {
          noticeId: NOTICE_ID,
          trouble: { noTicket: -1, senderMismatch: 0, stuck: 0 },
        },
      ],
      [
        'staff-action-log/record',
        {
          noticeId: NOTICE_ID,
          agentRef: 'a',
          targetId: 't',
          details: 'd',
          target: 'user',
        },
      ],
    ])('refuses a bad body at %s with a 400', async (contract, body) => {
      await call(contract, body).expect(400);
      expect(calledImplementations()).toEqual([]);
    });
  });

  describe('the signature', () => {
    const contract = 'service-level/level-of';
    const body = { requesterRef: 'user-1' };

    it('takes a call signed with the secret, for this organization and contract', async () => {
      await call(contract, body).expect(200);
      expect(impl.serviceLevel.levelOf).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['another secret', { secrets: 'another-secret-of-thirty-two-chars!!' }],
      ['another contract', { signedContract: 'account-card' }],
      [
        'another organization, named in the header',
        { organization: 'acme', signedOrganization: 'acme' },
      ],
      ['another organization, signed for', { signedOrganization: 'acme' }],
      ['no organization header', { organization: '' }],
      ['no signature', { header: '' }],
      ['a time more than five minutes ago', { offset: -302 }],
      ['a time more than five minutes ahead', { offset: 302 }],
      ['no value', { header: `t=${Math.floor(Date.now() / 1000)}` }],
      [
        'five values, the right one among them',
        { secrets: ['a', 'b', 'c', 'd', SECRET] },
      ],
      [
        'a body changed by one byte after it was signed',
        { sentBody: '{"requesterRef":"user-2"}' },
      ],
      [
        'no nonce (the format without one)',
        { mangle: (h: string) => h.replace(/,n=[0-9a-f]{32}/, '') },
      ],
      ['a nonce of 31 characters', { nonce: 'a'.repeat(31) }],
      ['a nonce of 33 characters', { nonce: 'a'.repeat(33) }],
      ['an upper-case nonce', { nonce: 'A'.repeat(32) }],
      ['a nonce not in hex', { nonce: 'z'.repeat(32) }],
      [
        'a nonce changed after it was signed',
        {
          mangle: (h: string) =>
            h.replace(/,n=[0-9a-f]{32}/, `,n=${'0'.repeat(32)}`),
        },
      ],
    ] as [string, Options][])(
      'refuses %s with a 401 that says nothing more, and runs nothing',
      async (_label, options) => {
        const res = await call(contract, body, options).expect(401);

        expect(res.body).toEqual({ message: 'Unauthorized', statusCode: 401 });
        expect(calledImplementations()).toEqual([]);
      },
    );

    it('takes either value while the Help Desk replaces the secret', async () => {
      // The Help Desk has a new secret and still signs with the one
      // CircleSfera has, second.
      await call(contract, body, {
        secrets: ['new-secret-circlesfera-does-not-have-yet', SECRET],
      }).expect(200);
      // CircleSfera has moved to the new one, first.
      await call(contract, body, {
        secrets: [SECRET, 'previous-secret-still-signing-for-a-day'],
        offset: -1,
      }).expect(200);
    });

    const NONCE = '0123456789abcdef0123456789abcdef';

    it('refuses a call it has already taken, and remembers its nonce past the window', async () => {
      const header = signAsHelpdesk(
        SECRET,
        { organization: ORGANIZATION, contract, body: JSON.stringify(body) },
        Date.now() / 1000,
        NONCE,
      );

      await call(contract, body, { header }).expect(200);
      const res = await call(contract, body, { header }).expect(401);

      expect(res.body).toEqual({ message: 'Unauthorized', statusCode: 401 });
      expect(impl.serviceLevel.levelOf).toHaveBeenCalledTimes(1);
      expect(await redis.ttl(seenNonceKey(NONCE))).toBe(SEEN_NONCE_SECONDS);
      expect(SEEN_NONCE_SECONDS).toBeGreaterThan(600);
      expect(warnLines()).toEqual(['Help Desk calls refused as replay: 1']);
    });

    it('takes two calls alike signed in the same second, each with its own nonce', async () => {
      const at = Math.floor(Date.now() / 1000);
      const sign = () =>
        signAsHelpdesk(
          SECRET,
          { organization: ORGANIZATION, contract, body: JSON.stringify(body) },
          at,
        );
      const [first, second] = [sign(), sign()];

      // The same body, the same second: only the nonce tells them apart.
      expect(first.split(',n=')[0]).toBe(second.split(',n=')[0]);
      const statuses = await Promise.all([
        call(contract, body, { header: first }).then((res) => res.status),
        call(contract, body, { header: second }).then((res) => res.status),
      ]);

      expect(statuses).toEqual([200, 200]);
      expect(impl.serviceLevel.levelOf).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['another timestamp', { offset: -5 }],
      ['another body', { body: { requesterRef: 'user-2' } }],
      ['another contract', { contract: 'account-card' }],
      [
        'the other secret of a rotation',
        { secrets: ['previous-secret-still-signing-for-a-day', SECRET] },
      ],
    ] as [string, Options & { body?: object; contract?: string }][])(
      'refuses a nonce taken before, signed again validly with %s',
      async (_label, again) => {
        await call(contract, body, { nonce: NONCE }).expect(200);

        await call(again.contract ?? contract, again.body ?? body, {
          ...again,
          nonce: NONCE,
        }).expect(401);

        expect(calledImplementations()).toHaveLength(1);
        expect(warnLines()).toEqual(['Help Desk calls refused as replay: 1']);
      },
    );

    it('takes the organization slug from its setting', async () => {
      settings.HELPDESK_HOST_ORGANIZATION = 'circlesfera-staging';

      await call(contract, body).expect(401);
      await call(contract, body, {
        organization: 'circlesfera-staging',
        signedOrganization: 'circlesfera-staging',
      }).expect(200);
    });

    it('answers 503 and runs nothing when it cannot tell a replay apart', async () => {
      redis.failing = true;

      await call(contract, body).expect(503);
      expect(calledImplementations()).toEqual([]);
    });

    it('writes no line per refusal: a burst of unsigned calls to every route is one line with its count', async () => {
      // An application of its own, so the burst counts against no other
      // test's throttle.
      const own = await bootApp(settings, new FakeRedis(), implementations());
      try {
        for (const route of HOST_CONTRACT_PATHS) {
          for (let i = 0; i < 3; i += 1) {
            await request(own.getHttpServer())
              .post(`/api/v1/helpdesk-host/${route}`)
              .set('content-type', 'application/json')
              .set('X-Helpdesk-Organization', ORGANIZATION)
              .send('{}')
              .expect(401);
          }
        }
        const written = () =>
          vi.mocked(Logger.prototype.warn).mock.calls.map((c) => String(c[0]));

        expect(written()).toEqual([]);
        own.get(HostRefusalLog).flush();
        expect(written()).toEqual([
          `Help Desk calls refused as no-signature: ${HOST_CONTRACT_PATHS.length * 3}`,
        ]);
      } finally {
        await own.close();
      }
    });

    it('logs only the kind of each refusal: never the header, the body or the secret', async () => {
      const sensitive = {
        noticeId: NOTICE_ID,
        ticket: TICKET,
        body: 'Your password reset is done',
      };
      const header = signAsHelpdesk(
        'another-secret-of-thirty-two-chars!!',
        {
          organization: ORGANIZATION,
          contract: 'requester-notifier/answer',
          body: JSON.stringify(sensitive),
        },
        Date.now() / 1000,
      );
      await call('requester-notifier/answer', sensitive, { header }).expect(
        401,
      );
      await call(contract, body, { organization: 'acme' }).expect(401);
      await call(contract, body, { offset: -302 }).expect(401);
      app.get(HostRefusalLog).flush();

      const logged = (['log', 'error', 'warn', 'debug', 'verbose'] as const)
        .flatMap((level) => vi.mocked(Logger.prototype[level]).mock.calls)
        .map((args) => args.map(String).join(' '))
        .join('\n');
      expect(warnLines()).toEqual([
        'Help Desk calls refused as mismatch: 1',
        'Help Desk calls refused as organization: 1',
        'Help Desk calls refused as stale: 1',
      ]);
      for (const secretOrContent of [
        header,
        header.split(',v1=')[1],
        header.split(',n=')[1].slice(0, 32),
        SECRET,
        'ana@example.com',
        'password reset',
        'acme',
      ]) {
        expect(logged).not.toContain(secretOrContent);
      }
    });
  });

  describe('the notices', () => {
    const contract = HOST_NOTICE_CONTRACT.answer;

    it('acts once on a notice sent again with the same id, and answers each copy 2xx', async () => {
      const first = await call(contract, BODIES[contract]);
      // A retry is signed afresh by the Help Desk.
      const again = await call(contract, BODIES[contract], { offset: -30 });

      expect(first.status).toBe(204);
      expect(again.status).toBe(204);
      expect(impl.notifier.answer).toHaveBeenCalledTimes(1);
    });

    it('does not record a notice it failed to act on: answers 5xx, and acts when it is sent again', async () => {
      impl.notifier.answer
        .mockRejectedValueOnce(new Error('provider down for ana@example.com'))
        .mockResolvedValueOnce(undefined);

      await call(contract, BODIES[contract]).expect(503);
      expect(await redis.get(noticeKey(NOTICE_ID))).toBeNull();
      await call(contract, BODIES[contract], { offset: -30 }).expect(204);

      expect(impl.notifier.answer).toHaveBeenCalledTimes(2);
      expect(warnLines()).toEqual([
        'Help Desk notice requester-notifier/answer failed: Error',
      ]);
    });

    it('acts once on two copies sent side by side', async () => {
      let finish!: () => void;
      impl.notifier.answer.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );

      const first = call(contract, BODIES[contract]).then((res) => res.status);
      await vi.waitFor(() =>
        expect(impl.notifier.answer).toHaveBeenCalledTimes(1),
      );
      const second = await call(contract, BODIES[contract], { offset: -30 });
      finish();

      expect(await first).toBe(204);
      expect(second.status).toBe(409);
      expect(impl.notifier.answer).toHaveBeenCalledTimes(1);
    });
  });

  describe('through the whole HTTP stack', () => {
    it('checks the signature over the exact bytes received, not the body written out again', async () => {
      // Spacing and key order as no serialiser of the parsed body would
      // write them.
      const sent = '{ "requesterRefs" : [ "user-1" ]\n}';
      impl.requesters.describe.mockResolvedValue(new Map());

      await call('requester-directory/describe', sent).expect(200);
      expect(impl.requesters.describe).toHaveBeenCalledWith(['user-1']);

      // Signed over the parsed body written out again: not what was sent.
      await call('requester-directory/describe', sent, {
        header: signAsHelpdesk(
          SECRET,
          {
            organization: ORGANIZATION,
            contract: 'requester-directory/describe',
            body: JSON.stringify(JSON.parse(sent)),
          },
          Date.now() / 1000 - 1,
        ),
      }).expect(401);
    });

    it('needs no CSRF token and no cookie, while the rest of the application still does', async () => {
      await call('service-level/level-of', { requesterRef: 'user-1' }).expect(
        200,
      );
      await request(app.getHttpServer())
        .post('/api/v1/other')
        .send({})
        .expect(403);
    });

    it('refuses a call that is not JSON: there are no bytes to check', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/helpdesk-host/service-level/level-of')
        .set('content-type', 'text/plain')
        .set('X-Helpdesk-Organization', ORGANIZATION)
        .set(
          'X-Helpdesk-Signature',
          signAsHelpdesk(
            SECRET,
            {
              organization: ORGANIZATION,
              contract: 'service-level/level-of',
              body: 'requesterRef=user-1',
            },
            Date.now() / 1000,
          ),
        )
        .send('requesterRef=user-1')
        .expect(401);
      expect(calledImplementations()).toEqual([]);
    });
  });
});

describe('The throttle of the Help Desk routes', () => {
  it('fits the Help Desk: 20 notices side by side, 240 a minute and 14,400 an hour of one contract', () => {
    expect(HELPDESK_HOST_THROTTLE.short.limit).toBeGreaterThanOrEqual(20);
    expect(HELPDESK_HOST_THROTTLE.medium.limit).toBeGreaterThanOrEqual(240 * 2);
    expect(HELPDESK_HOST_THROTTLE.long.limit).toBeGreaterThanOrEqual(
      14_400 * 2,
    );
  });

  it('refuses the call past the limit of a second', async () => {
    const settings: Record<string, string | undefined> = {
      HELPDESK_HOST_SIGNING_SECRET: SECRET,
    };
    const app = await bootApp(settings, new FakeRedis(), implementations());
    try {
      const server = app.getHttpServer();
      const statuses = await Promise.all(
        Array.from({ length: HELPDESK_HOST_THROTTLE.short.limit + 1 }, () =>
          request(server)
            .post('/api/v1/helpdesk-host/account-card')
            .set('content-type', 'application/json')
            .send('{}')
            .then((res) => res.status),
        ),
      );
      expect(statuses.filter((status) => status === 401)).toHaveLength(
        HELPDESK_HOST_THROTTLE.short.limit,
      );
      expect(statuses.filter((status) => status === 429)).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
