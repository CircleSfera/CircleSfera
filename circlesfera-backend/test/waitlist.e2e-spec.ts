import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { EmailService } from '../src/email/email.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WaitlistService } from '../src/waitlist/waitlist.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// An email is on the Waitlist once, however many times and at the same
// moment it is sent, and is written to once.
describe('Waitlist (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const email = `waitlist_${uniqueSuffix()}@example.com`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    try {
      await prisma?.waitlist.deleteMany({ where: { email } });
    } finally {
      await app?.close();
    }
  });

  it('keeps an email once, in the language it was first left in', async () => {
    const confirm = vi
      .spyOn(app.get(EmailService), 'sendWaitlistJoinedEmail')
      .mockResolvedValue(undefined);
    const waitlist = app.get(WaitlistService);

    await waitlist.join(email, 'en');
    await Promise.all([waitlist.join(email, 'es'), waitlist.join(email, 'es')]);

    const rows = await prisma.waitlist.findMany({ where: { email } });
    expect(rows).toMatchObject([{ email, locale: 'en', status: 'VALID' }]);
    expect(confirm).toHaveBeenCalledTimes(1);

    // The link of that email deletes it, and pressed again does nothing.
    const { id } = confirm.mock.calls[0][0];
    expect(id).toBe(rows[0].id);
    await waitlist.leave(id);
    await waitlist.leave(id);
    expect(await prisma.waitlist.count({ where: { email } })).toBe(0);
    // Who left can join again.
    await waitlist.join(email, 'es');
    expect(await prisma.waitlist.count({ where: { email } })).toBe(1);
  });

  it('gives the newsletters logged as changes of the list their own action', async () => {
    const logged = (targetType: string, targetId: string) =>
      prisma.adminAuditLog.create({
        data: { action: 'UPDATE_WAITLIST', targetType, targetId },
      });
    const rows = await Promise.all([
      logged('NEWSLETTER', 'GLOBAL'),
      logged('whitelist', 'entry-1'),
    ]);
    const ids = rows.map(({ id }) => id);
    const sql = readFileSync(
      new URL(
        '../prisma/migrations/20270125110100_audit_log_names/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );
    try {
      for (const statement of sql.replace(/^--.*$/gm, '').split(';')) {
        if (statement.trim()) await prisma.$executeRawUnsafe(statement);
      }
      const find = (id: string) =>
        prisma.adminAuditLog.findUniqueOrThrow({ where: { id } });
      expect(await find(ids[0])).toMatchObject({ action: 'NEWSLETTER_SENT' });
      expect(await find(ids[1])).toMatchObject({
        action: 'UPDATE_WAITLIST',
        targetType: 'waitlist',
      });
    } finally {
      await prisma.adminAuditLog.deleteMany({ where: { id: { in: ids } } });
    }
  });
});
