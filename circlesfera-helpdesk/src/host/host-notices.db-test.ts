import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrganization, setOrganizationHost } from '../cli/commands.js';
import { helpdeskDatabaseUrl } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { newAuthKey } from '../testing/helpdesk-app.js';
import { type HostConfig, loadHostConfig } from './host.config.js';
import { HostClient } from './host-client.js';
import {
  HostNoticeWorker,
  NOTICE_LEASE_MS,
  NOTICE_MAX_AGE_MS,
  NOTICE_MAX_ATTEMPTS,
} from './host-notice-worker.js';
import {
  type ClaimedNotice,
  DELIVERED_RETENTION_MS,
  EXPIRED,
  HostNoticeOutbox,
  HostNotices,
  HttpRequesterNotifier,
  HttpStaffActionLog,
  HttpTeamChannel,
  NOTICE_CONTRACT,
  OUT_OF_ATTEMPTS,
} from './host-notices.js';
import { verifyHostSignature } from './host-signature.js';
import { HostEndpoints } from './http-host-contracts.js';

/**
 * The outbox against a real PostgreSQL, where instances run side by side for
 * real: the claim's FOR UPDATE SKIP LOCKED is what keeps two of them from
 * taking the same notice. Run with `npm run test:db` against a migrated
 * database for tests (CI: after the drift check, on its Postgres, in the
 * schema its address names).
 */
type Db = Parameters<typeof createOrganization>[0];

const INSTANCES = 4;
const NOTICES = 40;

/** A host that takes a while to answer, so that sends overlap. */
function slowHost(slug: string, secret: string) {
  const received: string[] = [];
  const bodies: unknown[] = [];
  let status = 204;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = init.body as string;
    const contract = url.slice('https://host.example.test/'.length);
    const signed = verifyHostSignature(
      secret,
      headers['X-Helpdesk-Signature'],
      { organization: slug, contract, body },
      Date.now() / 1000,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (!signed) return new Response(null, { status: 401 });
    received.push(JSON.parse(body).noticeId);
    bodies.push(JSON.parse(body));
    return new Response(null, { status });
  });
  return {
    fetch: fetch as unknown as typeof globalThis.fetch,
    received,
    bodies,
    answerWith(code: number) {
      status = code;
    },
  };
}

describe('the notice outbox on PostgreSQL', () => {
  let prismas: PrismaService[];
  let config: HostConfig;
  let organizationId: string;
  let slug: string;
  let host: ReturnType<typeof slowHost>;

  /**
   * One instance of the Help Desk: its own pool, outbox, worker and notice
   * contracts, for the organization of the test.
   */
  const instance = (prisma: PrismaService) => {
    const client = new HostClient({ fetch: host.fetch, warn: () => {} });
    const outbox = new HostNoticeOutbox(prisma);
    const endpoints = new HostEndpoints(prisma, config, client);
    const notices = new HostNotices({ current: () => organizationId }, outbox);
    return {
      outbox,
      worker: new HostNoticeWorker(outbox, endpoints, client),
      notifier: new HttpRequesterNotifier(notices),
      team: new HttpTeamChannel(notices),
      staffLog: new HttpStaffActionLog(notices),
    };
  };

  const rows = () =>
    prismas[0].helpdeskHostNotice.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'asc' },
    });

  /** A claim at `now`, as the worker makes it. */
  const claimAt = (outbox: HostNoticeOutbox, now: Date, limit = NOTICES) =>
    outbox.claim(
      now,
      limit,
      new Date(now.getTime() + NOTICE_LEASE_MS),
      new Date(now.getTime() - NOTICE_MAX_AGE_MS),
      NOTICE_MAX_ATTEMPTS,
    );

  /** The notices of this test's organization among those claimed. */
  const ours = (claimed: ClaimedNotice[]) =>
    claimed.filter((notice) => notice.organizationId === organizationId);

  beforeEach(async () => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
    config = loadHostConfig();
    prismas = Array.from(
      { length: INSTANCES },
      () => new PrismaService(helpdeskDatabaseUrl()),
    );
    slug = `notices-${randomUUID().slice(0, 8)}`;
    const db = prismas[0] as unknown as Db;
    organizationId = (await createOrganization(db, { slug, name: 'Notices' }))
      .id;
    const { secret } = await setOrganizationHost(db, config, {
      organization: slug,
      url: 'https://host.example.test',
    });
    host = slowHost(slug, secret);
  });

  afterEach(async () => {
    await prismas[0].helpdeskHostNotice.deleteMany({
      where: { organizationId },
    });
    await Promise.all(prismas.map((prisma) => prisma.$disconnect()));
    vi.unstubAllEnvs();
  });

  const keepNotices = async (outbox: HostNoticeOutbox) => {
    for (let i = 0; i < NOTICES; i += 1) {
      await outbox.add(organizationId, NOTICE_CONTRACT.recordStaffAction, {
        agentRef: 'agent-1',
        targetId: `ticket-${i}`,
        details: 'Answered',
        target: 'ticket',
      });
    }
  };

  it('never lets two instances take the same notice', async () => {
    const instances = prismas.map(instance);
    await keepNotices(instances[0].outbox);
    const now = new Date();
    const lease = new Date(now.getTime() + NOTICE_LEASE_MS);

    const taken = await Promise.all(
      instances.map(({ outbox }) => claimAt(outbox, now, NOTICES / 2)),
    );

    const ids = ours(taken.flat()).map((notice) => notice.id);
    expect(ids).toHaveLength(NOTICES);
    expect(new Set(ids).size).toBe(NOTICES);
    for (const row of await rows()) {
      expect(row.attempts).toBe(1);
      expect(row.nextAttemptAt.getTime()).toBe(lease.getTime());
    }
  });

  it('delivers every notice once with workers running side by side, signed', async () => {
    const instances = prismas.map(instance);
    await keepNotices(instances[0].outbox);

    for (let round = 0; round < 3; round += 1) {
      await Promise.all(instances.map(({ worker }) => worker.runOnce()));
    }

    const kept = await rows();
    expect(host.received).toHaveLength(NOTICES);
    expect(new Set(host.received)).toEqual(new Set(kept.map((row) => row.id)));
    for (const row of kept) {
      expect(row).toMatchObject({ status: 'DELIVERED', attempts: 1 });
      expect(row.deliveredAt).toBeInstanceOf(Date);
    }

    // Due again by its time, a delivered notice is still not taken.
    await prismas[0].helpdeskHostNotice.updateMany({
      where: { organizationId },
      data: { nextAttemptAt: new Date(0) },
    });
    await Promise.all(instances.map(({ worker }) => worker.runOnce()));
    expect(host.received).toHaveLength(NOTICES);
  });

  it('schedules a notice the host refused for later, and takes nothing before then', async () => {
    const { outbox, worker } = instance(prismas[0]);
    host.answerWith(503);
    await outbox.add(organizationId, NOTICE_CONTRACT.unmatchedSender, {
      address: 'someone@example.com',
    });

    const before = Date.now();
    await worker.runOnce();
    await worker.runOnce();

    const [row] = await rows();
    expect(row).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      lastFailure: 'status',
    });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(before);
    // Sent once: the second look found it not due yet.
    expect(host.received).toEqual([row.id]);
  });

  it('takes the earliest due notices first when more are due than it takes', async () => {
    const { outbox } = instance(prismas[0]);
    const now = Date.now();
    // Written latest due first, so that the table's own order is the
    // opposite of the order they are due in.
    await prismas[0].helpdeskHostNotice.createMany({
      data: [1, 2, 3, 4, 5, 6].map((dueMinutesAgo) => ({
        organizationId,
        contract: NOTICE_CONTRACT.unmatchedSender,
        payload: { address: `due-${dueMinutesAgo}-minutes-ago@example.com` },
        nextAttemptAt: new Date(now - dueMinutesAgo * 60_000),
      })),
    });

    const taken = ours(await claimAt(outbox, new Date(now), 3));

    expect(taken.map((notice) => notice.payload.address).sort()).toEqual([
      'due-4-minutes-ago@example.com',
      'due-5-minutes-ago@example.com',
      'due-6-minutes-ago@example.com',
    ]);
  });

  it('gives up, unsent, a due notice 24 hours old, and leaves one an attempt holds to it', async () => {
    const { outbox, worker } = instance(prismas[0]);
    const now = Date.now();
    const [old, held, young] = await Promise.all(
      ['old', 'held', 'young'].map((body) =>
        outbox.add(organizationId, NOTICE_CONTRACT.answer, { body }),
      ),
    );
    const madeAt = (id: string, at: number, nextAttemptAt = new Date(now)) =>
      prismas[0].helpdeskHostNotice.update({
        where: { id },
        data: { createdAt: new Date(at), nextAttemptAt },
      });
    await madeAt(old, now - NOTICE_MAX_AGE_MS - 1_000);
    // Taken for an attempt by an instance, its lease not over.
    await madeAt(
      held,
      now - NOTICE_MAX_AGE_MS - 1_000,
      new Date(now + NOTICE_LEASE_MS),
    );
    await madeAt(young, now - NOTICE_MAX_AGE_MS + 60_000);

    // The claim alone never takes the old one, given up or not.
    expect(
      ours(await claimAt(outbox, new Date(now))).map((notice) => notice.id),
    ).toEqual([young]);
    await prismas[0].helpdeskHostNotice.update({
      where: { id: young },
      data: { nextAttemptAt: new Date(now), attempts: 0 },
    });
    await worker.runOnce();

    const byId = new Map((await rows()).map((row) => [row.id, row]));
    expect(byId.get(old)).toMatchObject({
      status: 'FAILED',
      attempts: 0,
      lastFailure: EXPIRED,
      deliveredAt: null,
    });
    expect(byId.get(old)?.payload).toEqual({});
    expect(byId.get(held)).toMatchObject({
      status: 'PENDING',
      payload: { body: 'held' },
    });
    expect(byId.get(young)).toMatchObject({ status: 'DELIVERED' });
    expect(host.received).toEqual([young]);
  });

  it('never takes a notice whose attempts reached the most, and gives it up unsent with the failure kind it kept', async () => {
    const { outbox, worker } = instance(prismas[0]);
    const now = Date.now();
    const [spent, spentBare, spentOld, spentHeld, last] = await Promise.all(
      ['spent', 'spent-bare', 'spent-old', 'spent-held', 'last'].map((body) =>
        outbox.add(organizationId, NOTICE_CONTRACT.answer, { body }),
      ),
    );
    const set = (
      id: string,
      data: {
        attempts: number;
        lastFailure: string | null;
        createdAt?: Date;
        nextAttemptAt?: Date;
      },
    ) =>
      prismas[0].helpdeskHostNotice.update({
        where: { id },
        data: { nextAttemptAt: new Date(now), ...data },
      });
    await set(spent, { attempts: NOTICE_MAX_ATTEMPTS, lastFailure: 'timeout' });
    await set(spentBare, { attempts: NOTICE_MAX_ATTEMPTS, lastFailure: null });
    await set(spentOld, {
      attempts: NOTICE_MAX_ATTEMPTS,
      lastFailure: 'status',
      createdAt: new Date(now - NOTICE_MAX_AGE_MS - 1_000),
    });
    // Its last attempt still holds it.
    await set(spentHeld, {
      attempts: NOTICE_MAX_ATTEMPTS,
      lastFailure: 'status',
      nextAttemptAt: new Date(now + NOTICE_LEASE_MS),
    });
    await set(last, {
      attempts: NOTICE_MAX_ATTEMPTS - 1,
      lastFailure: 'status',
    });

    // The claim alone takes only the one with an attempt left.
    expect(
      ours(await claimAt(outbox, new Date(now))).map((notice) => [
        notice.id,
        notice.attempts,
      ]),
    ).toEqual([[last, NOTICE_MAX_ATTEMPTS]]);
    await set(last, {
      attempts: NOTICE_MAX_ATTEMPTS - 1,
      lastFailure: 'status',
    });

    const givenUp = await outbox.giveUp(
      new Date(now),
      new Date(now - NOTICE_MAX_AGE_MS),
      NOTICE_MAX_ATTEMPTS,
    );
    expect(
      givenUp
        .filter((entry) => entry.organization === slug)
        .sort((a, b) => a.failure.localeCompare(b.failure)),
    ).toEqual(
      [OUT_OF_ATTEMPTS, 'status', 'timeout'].map((failure) => ({
        contract: NOTICE_CONTRACT.answer,
        organization: slug,
        failure,
        count: 1,
      })),
    );
    await worker.runOnce();

    const byId = new Map((await rows()).map((row) => [row.id, row]));
    for (const [id, failure] of [
      [spent, 'timeout'],
      [spentBare, OUT_OF_ATTEMPTS],
      [spentOld, 'status'],
    ]) {
      expect(byId.get(id)).toMatchObject({
        status: 'FAILED',
        attempts: NOTICE_MAX_ATTEMPTS,
        lastFailure: failure,
        deliveredAt: null,
      });
      expect(byId.get(id)?.payload).toEqual({});
    }
    expect(byId.get(spentHeld)).toMatchObject({
      status: 'PENDING',
      payload: { body: 'spent-held' },
    });
    expect(byId.get(last)).toMatchObject({
      status: 'DELIVERED',
      attempts: NOTICE_MAX_ATTEMPTS,
    });
    expect(host.received).toEqual([last]);
  });

  it('sends what a notice said when its attempt took it, even after a newer attempt cleared it', async () => {
    const stale = instance(prismas[0]);
    const newer = instance(prismas[1]);
    const id = await stale.outbox.add(organizationId, NOTICE_CONTRACT.answer, {
      body: 'personal words',
    });
    const [kept] = await rows();
    const run = prismas[0].$queryRaw.bind(prismas[0]);
    let claimed: ClaimedNotice[] = [];
    vi.spyOn(prismas[0], '$queryRaw').mockImplementation((async (query: {
      sql: string;
    }) => {
      const result = await run(query as never);
      if (claimed.length === 0 && query.sql.includes('SET "attempts"')) {
        claimed = ours(result as ClaimedNotice[]);
        // Right after its claim the attempt stalls past its lease, and
        // another instance takes the notice again and gives it up.
        const [taken] = ours(
          await claimAt(
            newer.outbox,
            new Date(Date.now() + NOTICE_LEASE_MS + 1_000),
          ),
        );
        await newer.outbox.stop(taken.id, taken.attempts, 'FAILED', 'status');
      }
      return result;
    }) as never);

    await stale.worker.runOnce();

    // The claim returned all the attempt needs, as it took the notice.
    expect(claimed).toEqual([
      {
        id,
        organizationId,
        organization: slug,
        contract: NOTICE_CONTRACT.answer,
        payload: { body: 'personal words' },
        attempts: 1,
        createdAt: kept.createdAt,
      },
    ]);
    expect(host.bodies).toEqual([{ noticeId: id, body: 'personal words' }]);
    const [row] = await rows();
    expect(row).toMatchObject({
      status: 'FAILED',
      attempts: 2,
      lastFailure: 'status',
    });
    expect(row.payload).toEqual({});
  });

  it("writes an outcome only for the attempt that is still the latest, and clears a stopped notice's payload", async () => {
    const { outbox } = instance(prismas[0]);
    const id = await outbox.add(organizationId, NOTICE_CONTRACT.answer, {
      body: 'personal words',
    });
    const first = new Date();
    const [stale] = ours(await claimAt(outbox, first));
    // Its lease ends and another instance takes it again.
    const later = new Date(first.getTime() + NOTICE_LEASE_MS);
    const [latest] = ours(await claimAt(outbox, later));
    expect([stale.attempts, latest.attempts]).toEqual([1, 2]);

    const retryAt = new Date(later.getTime() + 60_000);
    expect(await outbox.retryAt(id, 1, 'status', retryAt)).toBe(false);
    expect(await outbox.stop(id, 1, 'FAILED', 'status')).toBe(false);
    const [kept] = await rows();
    expect(kept).toMatchObject({
      status: 'PENDING',
      attempts: 2,
      lastFailure: null,
      payload: { body: 'personal words' },
    });
    expect(kept.nextAttemptAt.getTime()).toBe(
      later.getTime() + NOTICE_LEASE_MS,
    );

    expect(await outbox.stop(id, 2, 'SKIPPED', 'not-configured')).toBe(true);
    const [stopped] = await rows();
    expect(stopped).toMatchObject({
      status: 'SKIPPED',
      attempts: 2,
      lastFailure: 'not-configured',
      contract: NOTICE_CONTRACT.answer,
    });
    expect(stopped.payload).toEqual({});
  });

  it("keeps a notice given through a contract only if the caller's transaction commits", async () => {
    const { notifier, team, staffLog } = instance(prismas[0]);
    const ticket = {
      id: 'ticket-1',
      reference: 1,
      subject: 'My account',
      email: 'ada@example.com',
      requesterRef: null,
    };
    const giveAll = async (tx: Parameters<typeof notifier.answer>[2]) => {
      await notifier.answer(ticket, 'An answer', tx);
      await notifier.remind(ticket, 3, tx);
      await notifier.unmatchedSender('someone@example.com', tx);
      await team.ticketOpened(ticket, tx);
      await team.requesterReplied(ticket, tx);
      await team.emailInTrouble(
        { noTicket: 1, senderMismatch: 0, stuck: 0 },
        tx,
      );
      await staffLog.record('agent-1', 'ticket-1', 'Answered', 'ticket', tx);
    };

    await expect(
      prismas[0].$transaction(async (tx) => {
        await giveAll(tx);
        throw new Error('the answer was not saved');
      }),
    ).rejects.toThrow('the answer was not saved');
    expect(await rows()).toEqual([]);

    await prismas[0].$transaction((tx) => giveAll(tx));
    expect(await rows()).toHaveLength(7);
  });

  it("keeps a notice only if the caller's transaction commits", async () => {
    const { outbox } = instance(prismas[0]);

    await expect(
      prismas[0].$transaction(async (tx) => {
        await outbox.add(
          organizationId,
          NOTICE_CONTRACT.answer,
          { body: 'rolled back' },
          tx,
        );
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    await prismas[0].$transaction((tx) =>
      outbox.add(
        organizationId,
        NOTICE_CONTRACT.answer,
        { body: 'committed' },
        tx,
      ),
    );

    expect((await rows()).map((row) => row.payload)).toEqual([
      { body: 'committed' },
    ]);
  });

  it('deletes delivered notices past their retention, and keeps pending ones', async () => {
    const { outbox } = instance(prismas[0]);
    const old = new Date(Date.now() - DELIVERED_RETENTION_MS - 1_000);
    const delivered = await outbox.add(organizationId, NOTICE_CONTRACT.answer, {
      body: 'old',
    });
    const pending = await outbox.add(organizationId, NOTICE_CONTRACT.answer, {
      body: 'waiting',
    });
    await prismas[0].helpdeskHostNotice.update({
      where: { id: delivered },
      data: { status: 'DELIVERED', createdAt: old },
    });
    await prismas[0].helpdeskHostNotice.update({
      where: { id: pending },
      data: { createdAt: old, nextAttemptAt: new Date(Date.now() + 60_000) },
    });

    await outbox.purge(Date.now());

    expect((await rows()).map((row) => row.id)).toEqual([pending]);
  });
});
