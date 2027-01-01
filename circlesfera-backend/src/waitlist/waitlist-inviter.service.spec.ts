import { setTimeout } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DAILY_RUN_MARK,
  TOLD_A_DAY,
  TOLD_AT_ONCE,
  UNMARK_WAITS_MS,
  WaitlistInviter,
} from './waitlist-inviter.service.js';

vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(async () => undefined),
}));

describe('WaitlistInviter', () => {
  const prisma = {
    $queryRaw: vi.fn(),
    waitlist: { updateMany: vi.fn() },
  };
  const emails = {
    sends: true,
    failingWhenUnqueued: vi.fn((act: () => Promise<unknown>) => act()),
    sendWaitlistOpenEmail: vi.fn(),
  };
  const settings = { isEnabled: vi.fn() };
  const redis = { set: vi.fn() };
  const inviter = new WaitlistInviter(
    prisma as never,
    emails as never,
    emails as never,
    settings as never,
    redis as never,
  );
  const person = (id: string, locale: 'en' | 'es' | null = 'en') => ({
    id,
    email: `${id}@example.com`,
    locale,
  });

  const TOLD_AT = new Date('2026-05-01T10:00:00Z');
  // Those still to be told, as they are read.
  const reads = vi.fn();
  // The mark of one, which answers when it was made, or nothing.
  const marks = vi.fn();
  const logged = vi.spyOn(Logger.prototype, 'error');

  beforeEach(() => {
    vi.clearAllMocks();
    logged.mockImplementation(() => undefined);
    emails.sends = true;
    reads.mockReset().mockResolvedValue([]);
    marks.mockReset().mockResolvedValue([{ toldOpenAt: TOLD_AT }]);
    prisma.$queryRaw.mockImplementation((sql: string[], ...values) =>
      sql.join('').includes('UPDATE') ? marks(...values) : reads(...values),
    );
    settings.isEnabled.mockResolvedValue(false);
    prisma.waitlist.updateMany.mockResolvedValue({ count: 1 });
    emails.sendWaitlistOpenEmail.mockReset().mockResolvedValue(undefined);
    redis.set.mockResolvedValue('OK');
  });

  describe('who has just joined', () => {
    it('is invited at once, before everyone while sign-ups are closed', async () => {
      await inviter.tellNow(person('ana'));
      settings.isEnabled.mockResolvedValue(true);
      await inviter.tellNow(person('eva', null));

      expect(emails.sendWaitlistOpenEmail.mock.calls).toEqual([
        ['ana@example.com', 'en', true],
        ['eva@example.com', 'es', false],
      ]);
    });

    it('can be told again after a day, unlike those the daily run tells', async () => {
      await inviter.tellNow(person('ana'));
      expect(marks.mock.lastCall?.at(-1).sql).toContain("interval '1 day'");

      reads.mockResolvedValue([person('eva')]);
      await inviter.tellNext(1, false);
      expect(marks.mock.lastCall?.at(-1).sql).not.toContain('interval');
    });

    it('is not written to when they may not be told', async () => {
      marks.mockResolvedValue([]);
      await inviter.tellNow(person('ana'));
      expect(emails.sendWaitlistOpenEmail).not.toHaveBeenCalled();
    });

    it('stays to be told, with no error of their own, when the email cannot be queued', async () => {
      emails.sendWaitlistOpenEmail.mockRejectedValue(new Error('queue down'));
      await expect(inviter.tellNow(person('ana'))).resolves.toBeUndefined();
      expect(prisma.waitlist.updateMany).toHaveBeenCalledWith({
        where: { id: 'ana', email: 'ana@example.com', toldOpenAt: TOLD_AT },
        data: { toldOpenAt: null },
      });
      expect(logged).toHaveBeenCalledTimes(1);
    });

    it('stays to be told when the database is down too, once it is back', async () => {
      emails.sendWaitlistOpenEmail.mockRejectedValue(new Error('queue down'));
      prisma.waitlist.updateMany
        .mockRejectedValueOnce(new Error('database down'))
        .mockRejectedValueOnce(new Error('database down'));
      await inviter.tellNow(person('ana'));
      await vi.waitFor(() =>
        expect(prisma.waitlist.updateMany).toHaveBeenCalledTimes(3),
      );
      expect(vi.mocked(setTimeout).mock.calls.map(([wait]) => wait)).toEqual(
        UNMARK_WAITS_MS.slice(0, 2),
      );
      expect(logged).toHaveBeenCalledTimes(1);
    });

    it('is written in the log, with no address, when it never comes back', async () => {
      emails.sendWaitlistOpenEmail.mockRejectedValue(new Error('queue down'));
      prisma.waitlist.updateMany.mockRejectedValue(new Error('database down'));
      await inviter.tellNow(person('ana'));
      await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(2));
      expect(prisma.waitlist.updateMany).toHaveBeenCalledTimes(
        UNMARK_WAITS_MS.length + 1,
      );
      expect(logged.mock.lastCall?.[0]).toBe(
        'The Waitlist: ana is marked as told and was not',
      );
    });

    it('is not marked as told while emails do not leave', async () => {
      emails.sends = false;
      await inviter.tellNow(person('ana'));
      expect(marks).not.toHaveBeenCalled();
    });
  });

  describe('those still waiting', () => {
    it('are read as many as asked for, never more than are told at a time', async () => {
      await inviter.tellNext(10, true);
      await inviter.tellNext(5_000, true);
      expect(reads.mock.calls.map((call) => call.at(-1))).toEqual([
        10,
        TOLD_AT_ONCE,
      ]);
    });

    it('are each written to in their language', async () => {
      reads.mockResolvedValue([person('ana'), person('eva', null)]);
      expect(await inviter.tellNext(50, true)).toEqual({
        told: 2,
        failed: false,
      });
      expect(emails.sendWaitlistOpenEmail.mock.calls).toEqual([
        ['ana@example.com', 'en', false],
        ['eva@example.com', 'es', false],
      ]);
    });

    it('are not written to when someone else told them meanwhile', async () => {
      reads.mockResolvedValue([person('ana')]);
      marks.mockResolvedValue([]);
      expect(await inviter.tellNext(50, true)).toEqual({
        told: 0,
        failed: false,
      });
      // Nor to an address that changed since it was read.
      expect(marks.mock.lastCall?.slice(0, 2)).toEqual([
        'ana',
        'ana@example.com',
      ]);
      expect(emails.sendWaitlistOpenEmail).not.toHaveBeenCalled();
    });

    it('wait for the next time from the one who cannot be told', async () => {
      reads.mockResolvedValue([person('ana'), person('eva'), person('leo')]);
      emails.sendWaitlistOpenEmail
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('queue down'));
      expect(await inviter.tellNext(50, true)).toEqual({
        told: 1,
        failed: true,
      });
      expect(prisma.waitlist.updateMany).toHaveBeenCalledExactlyOnceWith({
        // Its own mark, not a later one.
        where: { id: 'eva', email: 'eva@example.com', toldOpenAt: TOLD_AT },
        data: { toldOpenAt: null },
      });
      expect(emails.sendWaitlistOpenEmail).toHaveBeenCalledTimes(2);
    });

    it('are counted up to where the database stopped answering', async () => {
      reads.mockResolvedValue([person('ana'), person('eva')]);
      marks
        .mockResolvedValueOnce([{ toldOpenAt: TOLD_AT }])
        .mockRejectedValueOnce(new Error('database down'));
      expect(await inviter.tellNext(50, true)).toEqual({
        told: 1,
        failed: true,
      });
    });

    it('are not marked as told while emails do not leave', async () => {
      emails.sends = false;
      expect(await inviter.tellNext(50, true)).toEqual({
        told: 0,
        failed: true,
      });
      expect(reads).not.toHaveBeenCalled();
    });

    it('are counted', async () => {
      reads.mockResolvedValue([{ count: 3 }]);
      expect(await inviter.waiting()).toBe(3);
    });
  });

  describe('each day', () => {
    it('tells a few, once whichever server starts it', async () => {
      reads.mockResolvedValue([person('ana')]);
      await inviter.tellDaily();
      redis.set.mockResolvedValue(null);
      await inviter.tellDaily();

      expect(redis.set.mock.calls[0]).toEqual([
        DAILY_RUN_MARK,
        '1',
        'EX',
        expect.any(Number),
        'NX',
      ]);
      expect(reads.mock.calls.map((call) => call.at(-1))).toEqual([TOLD_A_DAY]);
      expect(emails.sendWaitlistOpenEmail.mock.calls).toEqual([
        ['ana@example.com', 'en', true],
      ]);
    });

    it('does not take the turn of the day while emails do not leave', async () => {
      emails.sends = false;
      await inviter.tellDaily();
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('leaves them for the next day when it cannot run', async () => {
      redis.set.mockRejectedValue(new Error('redis down'));
      await expect(inviter.tellDaily()).resolves.toBeUndefined();
      expect(reads).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledTimes(1);
    });
  });
});
