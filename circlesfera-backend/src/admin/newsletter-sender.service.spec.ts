import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  NEWSLETTERS_A_DAY,
  NewsletterSender,
  newsletterDay,
} from './newsletter-sender.service.js';

describe('NewsletterSender', () => {
  it('counts the days of where the emails leave from', () => {
    const day = (at: string) => newsletterDay(new Date(at)).toISOString();
    // One hour ahead in winter, two in summer.
    expect(day('2027-01-10T22:59:00Z')).toBe('2027-01-10T00:00:00.000Z');
    expect(day('2027-01-10T23:00:00Z')).toBe('2027-01-11T00:00:00.000Z');
    expect(day('2027-07-10T22:00:00Z')).toBe('2027-07-11T00:00:00.000Z');
  });

  it('takes nobody while emails do not leave', async () => {
    const prisma = { $transaction: vi.fn() };
    const sender = new NewsletterSender(
      prisma as never,
      { sends: false } as never,
    );
    await sender.sendSome();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('sends by day only, and leaves room for the emails people wait for', () => {
    const options = new Reflector().get(
      'SCHEDULE_CRON_OPTIONS',
      NewsletterSender.prototype.sendSome,
    );
    expect(options).toMatchObject({
      cronTime: '* 9-21 * * *',
      timeZone: 'Europe/Madrid',
    });
    // The provider sends 300 a day on its smallest plan.
    expect(NEWSLETTERS_A_DAY).toBeLessThanOrEqual(150);
  });
});
