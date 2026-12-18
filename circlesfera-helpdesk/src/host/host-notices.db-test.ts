import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrganization, setOrganizationHost } from '../cli/commands.js';
import { helpdeskDatabaseUrl } from '../prisma/prisma.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { newAuthKey } from '../testing/helpdesk-app.js';
import { type HostConfig, loadHostConfig } from './host.config.js';
import { HostClient } from './host-client.js';
import { HostNoticeWorker, NOTICE_LEASE_MS } from './host-notice-worker.js';
import {
  DELIVERED_RETENTION_MS,
  HostNoticeOutbox,
  NOTICE_CONTRACT,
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
    return new Response(null, { status });
  });
  return {
    fetch: fetch as unknown as typeof globalThis.fetch,
    received,
    answerWith(code: number) {
      status = code;
    },
  };
}

describe('the notice outbox on PostgreSQL', () => {
  let prismas: PrismaService[];
  let config: HostConfig;
  let organizationId: string;
  let host: ReturnType<typeof slowHost>;

  /** One instance of the Help Desk: its own pool, outbox and worker. */
  const instance = (prisma: PrismaService) => {
    const client = new HostClient({ fetch: host.fetch, warn: () => {} });
    const outbox = new HostNoticeOutbox(prisma);
    const endpoints = new HostEndpoints(prisma, config, client);
    return { outbox, worker: new HostNoticeWorker(outbox, endpoints, client) };
  };

  const rows = () =>
    prismas[0].helpdeskHostNotice.findMany({ where: { organizationId } });

  beforeEach(async () => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
    config = loadHostConfig();
    prismas = Array.from(
      { length: INSTANCES },
      () => new PrismaService(helpdeskDatabaseUrl()),
    );
    const slug = `notices-${randomUUID().slice(0, 8)}`;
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
      instances.map(({ outbox }) => outbox.claim(now, NOTICES / 2, lease)),
    );

    const ids = taken
      .flat()
      .filter((notice) => notice.organizationId === organizationId)
      .map((notice) => notice.id);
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
