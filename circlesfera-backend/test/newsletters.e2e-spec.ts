import { readFileSync } from 'node:fs';
import { ErrorCode } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminNewslettersService } from '../src/admin/admin-newsletters.service.js';
import {
  NEWSLETTERS_A_DAY,
  NEWSLETTERS_AT_ONCE,
  NewsletterSender,
  newsletterDay,
} from '../src/admin/newsletter-sender.service.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Long before any other account of this database, which are then not of the
// audience: only who was there when a newsletter was started is.
const JOINED = new Date('2001-01-01T00:00:00Z');
const STARTED = new Date('2001-01-02T00:00:00Z');
const LATER = new Date('2001-01-03T00:00:00Z');

// A newsletter reaches each of its people once, some each day, whatever
// stops on the way.
describe('Newsletters (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: AdminNewslettersService;
  let adminId = '';
  const mark = `newsletter-${uniqueSuffix()}`;
  const mail = (name: string) => `${name}.${mark}@example.com`;

  // The queue, as far as this goes: who it was given an email for.
  let queued: string[] = [];
  let refuses: (to: string) => boolean = () => false;
  const emails = {
    sends: true,
    failingWhenUnqueued: (act: () => Promise<void>) => act(),
    sendBroadcastEmail: async (to: string) => {
      // Another server has time to run meanwhile.
      await new Promise((done) => setTimeout(done, 5));
      if (refuses(to)) throw new Error('queue down');
      queued.push(to);
    },
  };
  const send = () => new NewsletterSender(prisma, emails as never).sendSome();

  const people = (
    count: number,
    more: Partial<Prisma.UserCreateManyInput> = {},
  ) =>
    prisma.user.createMany({
      data: Array.from({ length: count }, (_, n) => ({
        email: mail(`p${n}`),
        locale: 'en' as const,
        createdAt: JOINED,
        ...more,
      })),
    });
  const write = (more: Partial<Prisma.NewsletterUncheckedCreateInput> = {}) =>
    prisma.newsletter.create({
      data: {
        subject: mark,
        title: 'Hello',
        content: 'Body',
        recipients: 3,
        createdAt: STARTED,
        ...more,
      },
    });
  const read = (id: string) =>
    prisma.newsletter.findUniqueOrThrow({ where: { id } });
  const clean = async () => {
    await prisma.newsletter.deleteMany({ where: { subject: mark } });
    await prisma.user.deleteMany({ where: { email: { contains: mark } } });
    await prisma.adminAuditLog.deleteMany({
      where: { details: { contains: mark } },
    });
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    service = new AdminNewslettersService(prisma, emails as never);
    const admin = await prisma.adminIdentity.create({
      data: { email: mail('staff'), passwordHash: 'x', displayName: 'Staff' },
    });
    adminId = admin.id;
  });

  beforeEach(async () => {
    await clean();
    queued = [];
    refuses = () => false;
  });

  afterAll(async () => {
    try {
      await clean();
      await prisma.adminIdentity.deleteMany({ where: { id: adminId } });
    } finally {
      await app?.close();
    }
  });

  it('goes to each of its people once, two servers at the same time', async () => {
    await people(12);
    const { id } = await write({ recipients: 12 });

    await Promise.all([send(), send()]);

    expect([...queued].sort()).toEqual(
      Array.from({ length: 12 }, (_, n) => mail(`p${n}`)).sort(),
    );
    expect(await read(id)).toMatchObject({ status: 'SENT', sent: 12 });
    await send();
    expect(queued).toHaveLength(12);
  });

  it('goes to who still wants it, of the audience, there when it started', async () => {
    await people(3);
    const [first] = await prisma.user.findMany({
      where: { email: mail('p0') },
      select: { id: true },
    });
    await prisma.userSettings.create({
      data: { userId: first.id, newsletter: false },
    });
    await prisma.user.updateMany({
      where: { email: mail('p1') },
      data: { isActive: false },
    });
    for (const [name, more] of [
      ['late', { createdAt: LATER }],
      ['spanish', { locale: 'es' as const }],
    ] as const) {
      await prisma.user.create({
        data: {
          email: mail(name),
          createdAt: JOINED,
          ...more,
        },
      });
    }

    await write({ locale: 'en' });
    await send();
    expect(queued).toEqual([mail('p2')]);

    queued = [];
    await write({ locale: 'es', withPlan: false });
    await write({ withPlan: true });
    await send();
    expect(queued).toEqual([mail('spanish')]);
  });

  it('goes on where it was when the queue comes back', async () => {
    await people(3);
    const { id } = await write();
    let tries = 0;
    refuses = () => ++tries === 2;

    await send();
    expect(queued).toHaveLength(1);
    expect(await read(id)).toMatchObject({
      status: 'SENDING',
      sent: 1,
      sentThatDay: 1,
    });

    await send();
    expect(new Set(queued).size).toBe(3);
    expect(queued).toHaveLength(3);
    expect(await read(id)).toMatchObject({ status: 'SENT', sent: 3 });
  });

  it('sends so many a day, all newsletters together, and goes on the next', async () => {
    await people(5);
    const today = newsletterDay();
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const before = await write({
      status: 'STOPPED',
      sentOn: today,
      sentThatDay: NEWSLETTERS_A_DAY - 2,
    });
    const { id } = await write({
      recipients: 5,
      sentOn: yesterday,
      sentThatDay: NEWSLETTERS_A_DAY,
    });

    await send();
    await send();
    expect(queued).toHaveLength(2);
    expect(await read(id)).toMatchObject({
      status: 'SENDING',
      sent: 2,
      sentThatDay: 2,
    });

    // The day after, what was sent on this one no longer counts.
    await prisma.newsletter.updateMany({
      where: { id: { in: [id, before.id] } },
      data: { sentOn: yesterday },
    });
    await send();
    expect(new Set(queued).size).toBe(5);
  });

  it('leaves some for the next run', async () => {
    await people(NEWSLETTERS_AT_ONCE + 1);
    await write();
    await send();
    expect(queued).toHaveLength(NEWSLETTERS_AT_ONCE);
    await send();
    expect(new Set(queued).size).toBe(NEWSLETTERS_AT_ONCE + 1);
  });

  it('is started once, however many times it is asked for, and stopped', async () => {
    await people(2, { createdAt: new Date() });
    const id: string = crypto.randomUUID();
    const dto = {
      id,
      subject: mark,
      title: 'Hello',
      content: 'Body',
      locale: 'en' as const,
      plan: 'free' as const,
    };
    const answers = await Promise.all([
      service.start(adminId, dto),
      service.start(adminId, dto),
    ]);
    const { count, aDay } = await service.countRecipients(dto);
    expect(aDay).toBe(NEWSLETTERS_A_DAY);
    expect(count).toBeGreaterThanOrEqual(2);
    expect(answers).toEqual([
      { id, recipients: count },
      { id, recipients: count },
    ]);
    const log = () =>
      prisma.adminAuditLog.findMany({
        where: { targetId: id },
        orderBy: { createdAt: 'asc' },
        select: { adminId: true, action: true, details: true },
      });
    expect(await log()).toEqual([
      {
        adminId,
        action: 'NEWSLETTER_SENT',
        details: `Subject: ${mark} | People: ${count} | Audience: en, free`,
      },
    ]);
    expect((await service.list(1, 1)).data).toMatchObject([
      {
        id,
        subject: mark,
        status: 'SENDING',
        recipients: count,
        sent: 0,
        audience: ['en', 'free'],
        sentBy: 'Staff',
      },
    ]);

    await service.stop(adminId, id);
    await send();
    expect(queued).toEqual([]);
    expect(await read(id)).toMatchObject({ status: 'STOPPED', sent: 0 });
    expect((await log()).map(({ action }) => action)).toEqual([
      'NEWSLETTER_SENT',
      'NEWSLETTER_STOPPED',
    ]);
    await expect(service.stop(adminId, id)).rejects.toMatchObject({
      errorCode: ErrorCode.NEWSLETTER_NOT_SENDING,
    });
    await expect(
      service.stop(adminId, crypto.randomUUID()),
    ).rejects.toMatchObject({ errorCode: ErrorCode.NEWSLETTER_NOT_FOUND });
    expect(await log()).toHaveLength(2);
  });

  it('is not started while emails do not leave', async () => {
    const off = new AdminNewslettersService(prisma, {
      sends: false,
    } as never);
    await expect(
      off.start(adminId, { subject: mark, title: 'Hello', content: 'Body' }),
    ).rejects.toMatchObject({ errorCode: ErrorCode.EMAIL_SENDING_OFF });
    expect(await prisma.newsletter.count({ where: { subject: mark } })).toBe(0);
  });

  it('keeps on the list the ones from before there was one', async () => {
    const line = (details: string) =>
      prisma.adminAuditLog.create({
        data: {
          adminId,
          action: 'NEWSLETTER_SENT',
          targetType: 'NEWSLETTER',
          targetId: 'GLOBAL',
          details,
          createdAt: STARTED,
        },
      });
    const everyone = await line(`Subject: ${mark} | Success: 7 | Failed: 2`);
    const some = await line(
      `Subject: ${mark} | Success: 1 | Failed: 0 | Audience: es, paying`,
    );
    const other = await line(`Something else ${mark}`);
    const sql = readFileSync(
      'prisma/migrations/20270223090000_newsletters/migration.sql',
      'utf8',
    );
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('INSERT INTO')));

    const kept = { sentById: adminId, subject: mark, status: 'SENT' };
    expect(await read(everyone.id)).toMatchObject({
      ...kept,
      recipients: 9,
      sent: 7,
      locale: null,
      withPlan: null,
      createdAt: STARTED,
    });
    expect(await read(some.id)).toMatchObject({
      ...kept,
      recipients: 1,
      sent: 1,
      locale: 'es',
      withPlan: true,
    });
    expect(
      await prisma.newsletter.findUnique({ where: { id: other.id } }),
    ).toBeNull();
  });
});
