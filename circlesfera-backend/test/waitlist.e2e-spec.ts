import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WaitlistOpeningService } from '../src/admin/waitlist-opening.service.js';
import { AppModule } from '../src/app.module.js';
import { RegistrationService } from '../src/auth/registration.service.js';
import { AccountEmailsService } from '../src/email/account-emails.service.js';
import { EmailDeliveryService } from '../src/email/email-delivery.service.js';
import { ListEmailsService } from '../src/email/list-emails.service.js';
import {
  WaitlistInvitation,
  WaitlistLeave,
} from '../src/email/waitlist-leave.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SystemSettingsService } from '../src/system-settings/system-settings.service.js';
import { WaitlistService } from '../src/waitlist/waitlist.service.js';
import {
  TOLD_AT_ONCE,
  WaitlistInviter,
} from '../src/waitlist/waitlist-inviter.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// An email is on the Waitlist once, however many times and at the same
// moment it is sent, and is invited once a day at most.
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
    const invite = vi
      .spyOn(app.get(ListEmailsService), 'sendWaitlistOpenEmail')
      .mockResolvedValue(undefined);
    const sends = vi
      .spyOn(app.get(EmailDeliveryService), 'sends', 'get')
      .mockReturnValue(true);
    const waitlist = app.get(WaitlistService);
    // What the form does.
    const ask = async (locale: 'en' | 'es') => {
      const person = await waitlist.join(email, locale);
      if (person) await app.get(WaitlistInviter).tellNow(person);
    };

    await Promise.all([ask('en'), ask('en')]);
    await Promise.all([ask('es'), ask('es')]);

    const rows = await prisma.waitlist.findMany({ where: { email } });
    expect(rows).toMatchObject([{ email, locale: 'en', status: 'VALID' }]);
    expect(invite).toHaveBeenCalledTimes(1);

    // Asked for again: once more when a day has passed, and only then.
    const toldBefore = async (hours: number) => {
      await prisma.waitlist.update({
        where: { email },
        data: { toldOpenAt: new Date(Date.now() - hours * 60 * 60 * 1000) },
      });
      invite.mockClear();
      await Promise.all([ask('es'), ask('es')]);
      return invite.mock.calls.map(([to, locale]) => [to, locale]);
    };
    expect(await toldBefore(23)).toEqual([]);
    expect(await toldBefore(25)).toEqual([[email, 'en']]);

    // One whose email could not be queued stays to be told.
    await prisma.waitlist.update({
      where: { email },
      data: { toldOpenAt: null },
    });
    invite.mockRejectedValueOnce(new Error('queue down'));
    await ask('es');
    expect(
      await prisma.waitlist.findUnique({ where: { email } }),
    ).toMatchObject({ toldOpenAt: null });

    // Its link takes it off, and only it; who left can join again, and the
    // same link still takes them off.
    const other = `other_${email}`;
    await waitlist.join(other, 'en');
    const links = app.get(WaitlistLeave);
    const hash = links.verify(links.tokenForEmail(email)) as string;
    const there = () => prisma.waitlist.count({ where: { email } });
    try {
      await waitlist.leave(hash);
      await waitlist.leave(hash);
      expect(await there()).toBe(0);
      await waitlist.join(email, 'es');
      expect(await there()).toBe(1);
      await waitlist.leave(hash);
      expect(await there()).toBe(0);
      expect(await prisma.waitlist.count({ where: { email: other } })).toBe(1);

      // A personal link invites its address while it waits, and no longer.
      const invited = (to: string) =>
        waitlist.invitedEmail(app.get(WaitlistInvitation).tokenForEmail(to));
      expect(await invited(other.toUpperCase())).toBe(other);
      expect(await invited(email)).toBeNull();
      await prisma.waitlist.update({
        where: { email: other },
        data: { status: 'REGISTERED' },
      });
      expect(await invited(other)).toBeNull();
      // With no account to their name, asking again puts them back to wait.
      await waitlist.join(other, 'en');
      expect(await invited(other)).toBe(other);
    } finally {
      invite.mockRestore();
      sends.mockRestore();
      await prisma.waitlist.deleteMany({ where: { email: other } });
    }
  });

  it('creates one account with a personal link while sign-ups are closed', async () => {
    const suffix = uniqueSuffix();
    const invitedAddress = `waitlist_in_${suffix}@example.com`;
    const closed = vi
      .spyOn(app.get(SystemSettingsService), 'isEnabled')
      .mockResolvedValue(false);
    const verification = vi
      .spyOn(app.get(AccountEmailsService), 'sendVerificationEmail')
      .mockResolvedValue(undefined);
    const invitationToken = app
      .get(WaitlistInvitation)
      .tokenForEmail(invitedAddress);
    const signUp = (address: string) =>
      app.get(RegistrationService).register({
        email: address,
        password: 'Waitlist-first-2468!',
        username: `wl_${suffix}`.slice(0, 20),
        dateOfBirth: '2000-01-01',
        invitationToken,
      });
    try {
      // Not on the list yet.
      await expect(signUp(invitedAddress)).rejects.toThrow(
        'REGISTRATION_CLOSED',
      );
      await prisma.waitlist.create({ data: { email: invitedAddress } });
      await expect(signUp(`other_${invitedAddress}`)).rejects.toThrow(
        'REGISTRATION_CLOSED',
      );
      await expect(signUp(invitedAddress)).resolves.toBeDefined();
      // Over as soon as there is an account, before its email is verified.
      expect(
        await app.get(WaitlistService).invitedEmail(invitationToken),
      ).toBeNull();
    } finally {
      closed.mockRestore();
      verification.mockRestore();
      await prisma.user.deleteMany({ where: { email: invitedAddress } });
      await prisma.waitlist.deleteMany({ where: { email: invitedAddress } });
    }
  });

  it('tells once that accounts can be created, and not who has one', async () => {
    const suffix = uniqueSuffix();
    const address = (name: string) => `waitlist_${name}_${suffix}@example.com`;
    const sent: string[] = [];
    const told = vi
      .spyOn(app.get(ListEmailsService), 'sendWaitlistOpenEmail')
      .mockImplementation(async (to) => {
        sent.push(to);
      });
    const open = vi
      .spyOn(app.get(SystemSettingsService), 'isEnabled')
      .mockResolvedValue(true);
    const sends = vi
      .spyOn(app.get(EmailDeliveryService), 'sends', 'get')
      .mockReturnValue(true);
    const started = new Date();
    const opening = app.get(WaitlistOpeningService);
    // The oldest of the list, so that others left by another test do not
    // fill the turn.
    await prisma.waitlist.createMany({
      data: ['ana', 'eva', 'leo', 'mia', 'noa'].map((name) => ({
        email: address(name),
        createdAt: new Date(0),
        // Noa registered, as the team wrote down.
        status: name === 'noa' ? 'REGISTERED' : 'VALID',
      })),
    });
    // More than are told at a time, one after the other behind those.
    const many = Array.from({ length: TOLD_AT_ONCE }, (_, i) =>
      address(`n${String(i).padStart(3, '0')}`),
    );
    await prisma.waitlist.createMany({
      data: many.map((to, i) => ({ email: to, createdAt: new Date(i + 1) })),
    });
    const user = await prisma.user.create({
      data: {
        email: address('LEO'),
        dateOfBirth: new Date('2000-01-01'),
        // Mia's is the email of a sign-in of the account, not its own.
        signIns: { create: { email: address('MIA'), password: 'unused' } },
      },
    });
    const ours = () => sent.filter((to) => to.includes(suffix)).sort();
    try {
      // One that cannot be queued is still to be told.
      told.mockRejectedValueOnce(new Error('queue down'));
      expect(await opening.tellNext(null!, 1)).toMatchObject({
        told: 0,
        failed: true,
      });
      expect(
        await prisma.waitlist.count({
          where: {
            email: { endsWith: `${suffix}@example.com` },
            toldOpenAt: { not: null },
          },
        }),
      ).toBe(0);
      // Those who have waited longest, up to as many as are told at a time.
      expect(await opening.tellNext(null!, TOLD_AT_ONCE)).toMatchObject({
        told: TOLD_AT_ONCE,
      });
      expect(ours()).toEqual([
        address('ana'),
        address('eva'),
        ...many.slice(0, TOLD_AT_ONCE - 2),
      ]);
      // The rest, once each though told by two at the same moment.
      await Promise.all([
        opening.tellNext(null!, TOLD_AT_ONCE),
        opening.tellNext(null!, TOLD_AT_ONCE),
      ]);
      expect(ours()).toEqual([address('ana'), address('eva'), ...many]);
      expect(
        await prisma.waitlist.count({
          where: {
            email: { endsWith: `${suffix}@example.com` },
            toldOpenAt: null,
          },
        }),
      ).toBe(3);
    } finally {
      open.mockRestore();
      sends.mockRestore();
      await prisma.waitlist.deleteMany({
        where: { email: { endsWith: `${suffix}@example.com` } },
      });
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.adminAuditLog.deleteMany({
        where: {
          action: 'WAITLIST_TOLD_OPEN',
          adminId: null,
          createdAt: { gte: started },
        },
      });
    }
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
