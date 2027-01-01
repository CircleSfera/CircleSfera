import { BrevoError } from '@getbrevo/brevo';
import type { ConfigService } from '@nestjs/config';
import { type Job, Queue, Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  getQueueJobOptions,
  QUEUE_NAMES,
} from '../src/common/constants/queue-policy.constants.js';
import { AccountEmailsService } from '../src/email/account-emails.service.js';
import { EmailDeliveryService } from '../src/email/email-delivery.service.js';
import type { SendMailOptions } from '../src/email/outgoing-email.js';
import { EmailProcessor } from '../src/email/processors/email.processor.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Where an email is, asked of a real queue with the real processor: whether a
// second step may be taken off rests on it, and a mocked queue answers what it
// is told to. Only the provider is not here.
describe('Where a queued email is (e2e)', () => {
  const connection = {
    host: process.env.REDIS_HOST || 'localhost',
    port: Number(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
  };
  // Of this run only: no other worker takes its emails.
  const name = `${QUEUE_NAMES.EMAIL_PROCESSING}-${uniqueSuffix()}`;
  const queue = new Queue<SendMailOptions>(name, {
    connection,
    defaultJobOptions: getQueueJobOptions(QUEUE_NAMES.EMAIL_PROCESSING),
  });
  const delivery = new EmailDeliveryService(
    { get: (key: string) => `any-${key}` } as unknown as ConfigService,
    queue,
    {} as never,
  );
  const emails = new AccountEmailsService(delivery, {} as never);
  let deliver = vi.spyOn(delivery, 'deliverMail');
  const processor = new EmailProcessor(delivery);
  let worker: Worker<SendMailOptions, void> | undefined;

  const work = () => {
    worker = new Worker<SendMailOptions, void>(
      name,
      (job, token) =>
        processor.process(job as Job<SendMailOptions, void, string>, token),
      { connection, concurrency: 1 },
    );
  };
  const rest = async () => {
    await worker?.close();
    worker = undefined;
  };
  const send = (jobId: string, to = jobId) =>
    emails.sendSecondStepResetEmail(`${to}@example.com`, 'en', 'waiting', {
      token: 'the-token',
      jobId,
      endsAt: new Date('2027-01-05T10:30:00Z'),
    });
  const stateOf = (jobId: string) => delivery.queuedEmailState(jobId);

  beforeAll(async () => {
    await queue.waitUntilReady();
  });
  afterAll(async () => {
    await rest();
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it.each([
    ['left, once it is delivered', 'sent', 'left', undefined],
    [
      'given up, once it is refused for good',
      'refused',
      'givenUp',
      new BrevoError({ message: 'no', statusCode: 400 }),
    ],
    [
      'waiting, while no sends are left',
      'no-credits',
      'waiting',
      new BrevoError({ message: 'no', statusCode: 402 }),
    ],
    ['waiting, between two tries', 'retried', 'waiting', new Error('timeout')],
  ])('is %s', async (_, jobId, said, failure) => {
    if (failure) deliver.mockRejectedValue(failure);
    else deliver.mockResolvedValue(undefined);
    await send(jobId);
    expect(await stateOf(jobId)).toBe('waiting');
    const tries = deliver.mock.calls.length;
    work();

    await vi.waitFor(
      async () => {
        expect(deliver.mock.calls.length).toBe(tries + 1);
        expect(await queue.getActiveCount()).toBe(0);
      },
      { timeout: 10_000 },
    );
    await rest();
    expect(await stateOf(jobId)).toBe(said);
  });

  // Queued by a server that could send, taken by one that no longer can.
  it('is not left where emails cannot leave', async () => {
    deliver.mockRestore();
    const mute = new EmailDeliveryService(
      { get: () => undefined } as unknown as ConfigService,
      queue,
      {} as never,
    );
    await send('no-key');
    worker = new Worker<SendMailOptions, void>(
      name,
      (job, token) =>
        new EmailProcessor(mute).process(
          job as Job<SendMailOptions, void, string>,
          token,
        ),
      { connection, concurrency: 1 },
    );
    await vi.waitFor(
      async () =>
        expect((await queue.getJob('no-key'))?.attemptsMade).toBeGreaterThan(0),
      { timeout: 10_000 },
    );
    await rest();
    expect(await stateOf('no-key')).not.toBe('left');
    await delivery.dropQueuedEmail('no-key');
    deliver = vi.spyOn(delivery, 'deliverMail');
  });

  it('is unknown when it never reached the queue', async () => {
    await expect(stateOf('never-sent')).resolves.toBe('unknown');
  });

  it('leaves before those that wait already, and no more once it is dropped', async () => {
    deliver.mockResolvedValue(undefined);
    deliver.mockClear();
    await queue.add('send-transactional-email', {
      to: 'ordinary@example.com',
      subject: 's',
      html: 'h',
    });
    await send('dropped');
    await send('first');
    await delivery.dropQueuedEmail('dropped');
    await delivery.dropQueuedEmail('never-sent');
    expect(await stateOf('dropped')).toBe('unknown');
    work();

    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2), {
      timeout: 10_000,
    });
    await rest();
    expect(deliver.mock.calls.map(([mail]) => mail.to)).toEqual([
      'first@example.com',
      'ordinary@example.com',
    ]);
    expect(await stateOf('first')).toBe('left');
  });
});
