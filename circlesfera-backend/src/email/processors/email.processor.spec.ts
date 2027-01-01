import { BrevoError } from '@getbrevo/brevo';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { DelayedError, UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailDeliveryService } from '../email-delivery.service.js';
import { EmailProcessor } from './email.processor.js';

describe('EmailProcessor', () => {
  let processor: EmailProcessor;

  const mockEmailService = {
    deliverMail: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailProcessor,
        { provide: EmailDeliveryService, useValue: mockEmailService },
      ],
    }).compile();

    processor = module.get<EmailProcessor>(EmailProcessor);
  });

  it('should be defined', () => {
    expect(processor).toBeDefined();
  });

  it('throws UnrecoverableError for an unknown job name', async () => {
    const job = {
      name: 'not-a-real-job',
      data: { to: 'x@example.com', subject: 's', html: 'h' },
    } as Job<any, void, string>;

    await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);
    expect(mockEmailService.deliverMail).not.toHaveBeenCalled();
  });

  it('delivers the mail on a valid job', async () => {
    mockEmailService.deliverMail.mockResolvedValue(undefined);
    const job = {
      name: 'send-transactional-email',
      data: { to: 'x@example.com', subject: 's', html: 'h' },
    } as Job<any, void, string>;

    await processor.process(job);
    expect(mockEmailService.deliverMail).toHaveBeenCalledWith(job.data);
  });

  describe('at night', () => {
    afterEach(() => vi.useRealTimers());

    const queued = (newsletter?: object) => ({
      name: 'send-transactional-email',
      data: { to: 'x@example.com', subject: 's', html: 'h', newsletter },
      timestamp: Date.now(),
      moveToDelayed: vi.fn(),
    });
    const copy = { newsletterId: 'n', userId: 'u' };

    // One hour ahead in winter, two in summer.
    it.each([
      ['2027-01-10T07:59:00Z', false],
      ['2027-01-10T08:00:00Z', true],
      ['2027-01-10T20:59:00Z', true],
      ['2027-01-10T21:00:00Z', false],
      ['2027-01-10T23:30:00Z', false],
      ['2027-07-10T07:00:00Z', true],
      ['2027-07-10T20:00:00Z', false],
    ])('at %s a copy of a newsletter leaves: %s', async (at, leaves) => {
      vi.useFakeTimers({ now: new Date(at), toFake: ['Date'] });
      mockEmailService.deliverMail.mockResolvedValue(undefined);
      const job = queued(copy);
      const sent = processor.process(job as never, 'lock');
      if (leaves) {
        await sent;
        expect(mockEmailService.deliverMail).toHaveBeenCalledOnce();
        return;
      }
      await expect(sent).rejects.toBeInstanceOf(DelayedError);
      expect(mockEmailService.deliverMail).not.toHaveBeenCalled();
      expect(job.moveToDelayed).toHaveBeenCalledWith(
        Date.now() + 60 * 60 * 1000,
        'lock',
      );
    });

    it('any other email leaves', async () => {
      vi.useFakeTimers({
        now: new Date('2027-01-10T02:00:00Z'),
        toFake: ['Date'],
      });
      mockEmailService.deliverMail.mockResolvedValue(undefined);
      await processor.process(queued() as never, 'lock');
      expect(mockEmailService.deliverMail).toHaveBeenCalledOnce();
    });
  });

  describe('refused because no sends are left', () => {
    const HOUR = 60 * 60 * 1000;
    const refused = [
      ['by its status', new BrevoError({ message: 'no', statusCode: 402 })],
      [
        'by its code',
        new BrevoError({
          message: 'no',
          statusCode: 400,
          body: { code: 'not_enough_credits' },
        }),
      ],
    ] as const;
    const emailQueued = (ago: number) => ({
      name: 'send-transactional-email',
      data: { to: 'x@example.com', subject: 's', html: 'h' },
      timestamp: Date.now() - ago,
      moveToDelayed: vi.fn(),
    });

    it.each(refused)('waits an hour, told %s', async (_how, error) => {
      mockEmailService.deliverMail.mockRejectedValue(error);
      const job = emailQueued(HOUR);
      const before = Date.now();

      await expect(
        processor.process(job as never, 'lock'),
      ).rejects.toBeInstanceOf(DelayedError);

      const [until, token] = job.moveToDelayed.mock.calls[0];
      expect(until).toBeGreaterThanOrEqual(before + HOUR);
      expect(token).toBe('lock');
    });

    it('asks again sooner for one that goes first', async () => {
      mockEmailService.deliverMail.mockRejectedValue(refused[0][1]);
      const job = emailQueued(HOUR);
      Object.assign(job.data, { goesFirst: true });

      await expect(
        processor.process(job as never, 'lock'),
      ).rejects.toBeInstanceOf(DelayedError);
      const wait = job.moveToDelayed.mock.calls[0][0] - Date.now();
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(HOUR / 12);
    });

    it('is given up after two days', async () => {
      mockEmailService.deliverMail.mockRejectedValue(refused[0][1]);
      const job = emailQueued(49 * HOUR);

      await expect(
        processor.process(job as never, 'lock'),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(job.moveToDelayed).not.toHaveBeenCalled();
    });
  });

  it('rethrows a transient failure so BullMQ retries it', async () => {
    mockEmailService.deliverMail.mockRejectedValue(new Error('network blip'));
    const job = {
      name: 'send-transactional-email',
      data: { to: 'x@example.com', subject: 's', html: 'h' },
    } as Job<any, void, string>;

    await expect(processor.process(job)).rejects.toThrow('network blip');
  });

  it('wraps a permanent Brevo failure in UnrecoverableError', async () => {
    const { BrevoError } = await import('@getbrevo/brevo');
    mockEmailService.deliverMail.mockRejectedValue(
      new BrevoError({ message: 'bad request', statusCode: 400 }),
    );
    const job = {
      name: 'send-transactional-email',
      data: { to: 'x@example.com', subject: 's', html: 'h' },
    } as Job<any, void, string>;

    const error = await processor.process(job).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    // Kept with the failed job and logged: never the whole address.
    expect((error as Error).message).toContain('bad request');
    expect((error as Error).message).not.toContain('x@example.com');
  });
});
