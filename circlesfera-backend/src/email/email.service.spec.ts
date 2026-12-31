import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { QUEUE_NAMES } from '../common/constants/queue-policy.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  EmailService,
  isTransientBrevoFailure,
  MAX_EMAILS_PER_RECIPIENT_WINDOW,
  maskEmail,
} from './email.service.js';
import { NewsletterUnsubscribe } from './newsletter-unsubscribe.js';
import { WaitlistInvitation, WaitlistLeave } from './waitlist-leave.js';

// No account owns these addresses, so emails use the default language.
const mockPrisma = {
  user: {
    findUnique: vi.fn().mockResolvedValue(null),
    findFirst: vi.fn(),
  },
  newsletter: { findFirst: vi.fn() },
};

const mockSendTransacEmail = vi.fn();
const invitationTokens = { tokenForEmail: () => 'invitation.token' };
const newsletterTokens = { tokenFor: (id: string) => `tok.${id}` };
const waitlistTokens = { tokenForEmail: () => 'leave.token' };

const { MockBrevoError } = vi.hoisted(() => {
  class MockBrevoError extends Error {
    statusCode?: number;
    constructor(message: string, statusCode?: number) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  return { MockBrevoError };
});

vi.mock('@getbrevo/brevo', () => {
  return {
    BrevoClient: class {
      transactionalEmails = {
        sendTransacEmail: mockSendTransacEmail,
      };
    },
    BrevoError: MockBrevoError,
  };
});

describe('EmailService', () => {
  let service: EmailService;
  let mockConfigService: { get: Mock };
  let mockEmailQueue: { add: Mock; getJob: Mock; getJobCounts: Mock };
  let mBrevoInstance: {
    transactionalEmails: { sendTransacEmail: Mock };
  };

  beforeEach(async () => {
    mockConfigService = {
      get: vi.fn(),
    };

    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'BREVO_API_KEY') return 'test_brevo_key';
      if (key === 'FRONTEND_URL') return 'http://localhost:5173';
      if (key === 'EMAIL_FROM') return 'noreply@circlesfera.com';
      if (key === 'EMAIL_FROM_NAME') return 'CircleSfera';
      if (key === 'NODE_ENV') return 'production';
      return null;
    });

    mockEmailQueue = {
      add: vi.fn().mockResolvedValue({}),
      getJob: vi.fn(),
      getJobCounts: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: NewsletterUnsubscribe, useValue: newsletterTokens },
        { provide: WaitlistLeave, useValue: waitlistTokens },
        { provide: WaitlistInvitation, useValue: invitationTokens },
        {
          provide: getQueueToken(QUEUE_NAMES.EMAIL_PROCESSING),
          useValue: mockEmailQueue,
        },
      ],
    }).compile();

    service = module.get<EmailService>(EmailService);
    // Since BrevoClient is instantiated inside, we mock its shape
    const { BrevoClient } = await import('@getbrevo/brevo');
    mBrevoInstance = new BrevoClient({ apiKey: 'dummy' }) as unknown as {
      transactionalEmails: { sendTransacEmail: Mock };
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('Instantiation', () => {
    it('should be defined', () => {
      expect(service).toBeDefined();
    });

    it('should initialize without brevo API key and skip enqueueing', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'BREVO_API_KEY') return undefined;
        return null;
      });
      const module = await Test.createTestingModule({
        providers: [
          EmailService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: PrismaService, useValue: mockPrisma },
          { provide: NewsletterUnsubscribe, useValue: newsletterTokens },
          { provide: WaitlistLeave, useValue: waitlistTokens },
          { provide: WaitlistInvitation, useValue: invitationTokens },
          {
            provide: getQueueToken(QUEUE_NAMES.EMAIL_PROCESSING),
            useValue: mockEmailQueue,
          },
        ],
      }).compile();
      const devService = module.get<EmailService>(EmailService);
      expect(devService.sends).toBe(false);
      expect(service.sends).toBe(true);

      // Attempting to send an email without API key should exit early without error
      await devService.sendWaitlistOpenEmail('test@example.com', 'en', true);
      expect(mockEmailQueue.add).not.toHaveBeenCalled();
    });

    it('swallows a Redis/BullMQ enqueue failure instead of throwing', async () => {
      mockEmailQueue.add.mockRejectedValueOnce(new Error('Redis unreachable'));

      // Caller (e.g. AuthService) already committed its own DB mutation --
      // an enqueue failure must not fail the HTTP response on top of that.
      await expect(
        service.sendVerificationEmail('test@example.com', 'token'),
      ).resolves.toBeUndefined();
    });

    it('fails a caller that asked to know, when an email it sends cannot be queued', async () => {
      const unreachable = new Error('Redis unreachable');
      mockEmailQueue.add.mockRejectedValue(unreachable);

      await expect(
        service.failingWhenUnqueued(() =>
          service.sendSupportGuestReplyEmail(
            'guest@example.com',
            'en',
            42,
            'Done.',
            '',
          ),
        ),
      ).rejects.toBe(unreachable);
      await expect(
        service.failingWhenUnqueued(async () => {
          // Across the awaits of the caller's own work too.
          await Promise.resolve();
          await service.sendSupportUnmatchedEmail('someone@example.com');
        }),
      ).rejects.toBe(unreachable);
      // Outside it, and once it has ended, the failure is logged as before.
      await expect(
        service.sendSupportUnmatchedEmail('someone@example.com'),
      ).resolves.toBeUndefined();
    });

    it('lets work started inside the caller go on as usual when asked to', async () => {
      const unreachable = new Error('queue unreachable');
      mockEmailQueue.add.mockRejectedValue(unreachable);

      await expect(
        service.failingWhenUnqueued(() =>
          service.asUsual(() =>
            service.sendSupportUnmatchedEmail('someone@example.com'),
          ),
        ),
      ).resolves.toBeUndefined();
    });

    it('answers a caller that asked to know as usual when its email is queued', async () => {
      await expect(
        service.failingWhenUnqueued(async () => {
          await service.sendSupportUnmatchedEmail('someone@example.com');
          return 'answered';
        }),
      ).resolves.toBe('answered');
      expect(mockEmailQueue.add).toHaveBeenCalledTimes(1);
    });
  });

  describe('isTransientBrevoFailure', () => {
    it('treats a non-BrevoError as transient', () => {
      expect(isTransientBrevoFailure(new Error('network blip'))).toBe(true);
      expect(isTransientBrevoFailure('some string')).toBe(true);
    });

    it('treats a BrevoError with no statusCode as transient', () => {
      expect(isTransientBrevoFailure(new MockBrevoError('timeout'))).toBe(true);
    });

    it('treats 429 as transient', () => {
      expect(
        isTransientBrevoFailure(new MockBrevoError('rate limited', 429)),
      ).toBe(true);
    });

    it('treats 5xx as transient', () => {
      expect(
        isTransientBrevoFailure(new MockBrevoError('server error', 503)),
      ).toBe(true);
    });

    it('treats other 4xx as permanent', () => {
      expect(
        isTransientBrevoFailure(new MockBrevoError('bad request', 400)),
      ).toBe(false);
      expect(
        isTransientBrevoFailure(new MockBrevoError('unauthorized', 401)),
      ).toBe(false);
    });
  });

  describe('Email Sending (enqueues, never calls Brevo directly)', () => {
    it('tells the Waitlist that accounts can be created, with the way in and the way out', async () => {
      await service.sendWaitlistOpenEmail('test@example.com', 'en', false);
      const mail = mockEmailQueue.add.mock.calls[0][1];
      expect(mail).toMatchObject({
        to: 'test@example.com',
        subject: 'You can create your CircleSfera account',
        // It is never held back.
        outsideRecipientQuota: true,
        headers: {
          'List-Unsubscribe':
            '<http://localhost:5173/api/v1/waitlist/leave?token=leave.token>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      });
      expect(mail.html).toContain(
        'href="http://localhost:5173/accounts/signup?token=invitation.token"',
      );
      expect(mail.html).not.toContain('before we open to everyone');
      expect(mail.html).toContain(
        'href="http://localhost:5173/waitlist/leave?token=leave.token"',
      );
    });

    it('says to the Waitlist that it comes in before everyone, while it does', async () => {
      await service.sendWaitlistOpenEmail('test@example.com', 'es', true);
      const { html } = mockEmailQueue.add.mock.calls[0][1];
      expect(html).toContain('Te toca entrar');
      expect(html).toContain('antes de que abramos a todo el mundo');
      expect(html).toContain('Salir de la Waitlist de CircleSfera');
    });

    it('should enqueue a verification email', async () => {
      await service.sendVerificationEmail('test@example.com', 'randomToken123');
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'test@example.com',
          subject: 'Verifica tu cuenta en CircleSfera',
        }),
      );
    });

    it('should enqueue a password reset email', async () => {
      await service.sendPasswordResetEmail(
        'reset@example.com',
        'resetTokenABC',
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'reset@example.com',
          subject: 'Recupera tu contraseña en CircleSfera',
        }),
      );
    });

    it('queues the password changed notice in the language it is given, linking to the reset request page and never to a token', async () => {
      await service.sendPasswordChangedEmail('own-sign-in@example.com', 'en');

      // The address may be a sign-in's own: the language is not looked up by it.
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'own-sign-in@example.com',
          subject: 'Your CircleSfera password was changed',
          // Reset requests filling the recipient's ceiling never hold it back.
          outsideRecipientQuota: true,
        }),
      );
      const queued = mockEmailQueue.add.mock.calls.at(-1)?.[1] as
        | { html: string }
        | undefined;
      const html = queued?.html ?? '';
      expect(html).toContain('/forgot-password"');
      expect(html).not.toContain('token=');
    });

    it.each([
      [
        'a recovery code used to sign in',
        () =>
          service.sendRecoveryCodeUsedEmail('own-sign-in@example.com', 'en', 4),
        'One of your CircleSfera recovery codes was used',
        'Codes you have left: 4.',
      ],
      [
        'a recovery code used to turn two-step verification off',
        () =>
          service.sendRecoveryCodeUsedEmail(
            'own-sign-in@example.com',
            'en',
            null,
          ),
        'One of your CircleSfera recovery codes was used',
        'Two-step verification was just turned off',
      ],
      [
        'recovery codes made again',
        () =>
          service.sendRecoveryCodesMadeEmail('own-sign-in@example.com', 'en'),
        'You have new CircleSfera recovery codes',
        'The ones you had no longer work.',
      ],
      [
        'a new device',
        () =>
          service.sendNewSignInEmail('own-sign-in@example.com', 'en', {
            userAgent: 'Windows Firefox/146.0',
            at: new Date('2026-01-05T10:30:00.000Z'),
          }),
        'New sign-in to CircleSfera',
        'Firefox on Windows',
      ],
      [
        'a new passkey',
        () =>
          service.sendSignInChangedEmail(
            'own-sign-in@example.com',
            'en',
            'passkeyAdded',
          ),
        'A passkey was added to your CircleSfera account',
        'tick “Also remove the passkeys of this email”',
      ],
    ])(
      'queues the notice of %s as that of a changed password',
      async (_, send, subject, says) => {
        await send();

        expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
        const queued = mockEmailQueue.add.mock.calls.at(-1)?.[1] as {
          html: string;
        };
        expect(queued).toMatchObject({
          to: 'own-sign-in@example.com',
          subject,
          outsideRecipientQuota: true,
        });
        expect(queued.html).toContain(says);
        expect(queued.html).toContain('/forgot-password"');
        expect(queued.html).not.toContain('token=');
      },
    );

    it.each([
      ['asked', undefined, 'Confirm that you want to turn off'],
      ['waiting', new Date('2027-01-05T10:30:00Z'), 'will be turned off on'],
    ] as const)(
      'queues the email of a second step reset %s with its link, never held back',
      async (step, endsAt, subject) => {
        await service.sendSecondStepResetEmail(
          'own-sign-in@example.com',
          'en',
          step,
          { token: 'the-token', jobId: 'the-job', endsAt },
        );

        const [, queued, job] = mockEmailQueue.add.mock.lastCall as [
          string,
          { html: string },
          object,
        ];
        expect(queued).toMatchObject({
          to: 'own-sign-in@example.com',
          subject: expect.stringContaining(subject),
          outsideRecipientQuota: true,
          goesFirst: true,
          mustLeave: true,
        });
        // Before those that wait already, and found again by its name.
        expect(job).toEqual({ jobId: 'the-job', lifo: true });
        expect(queued.html).toContain(
          '/accounts/two-step-reset?token=the-token"',
        );
      },
    );

    it.each([
      ['done', 'Two-step verification is off on CircleSfera', 'accounts/login'],
      ['notDone', 'We did not turn off two-step verification', 'support'],
    ] as const)(
      'answers the email of a second step reset %s, without a token, for the caller to keep',
      (step, subject, page) => {
        mockEmailQueue.add.mockClear();
        const mail = service.secondStepResetOutcomeMail(
          'own-sign-in@example.com',
          'en',
          step,
        );

        expect(mail).toMatchObject({
          to: 'own-sign-in@example.com',
          subject,
          outsideRecipientQuota: true,
          goesFirst: true,
        });
        expect(mail.html).toContain(`/${page}"`);
        expect(mail.html).not.toContain('token=');
        expect(mockEmailQueue.add).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['failed', 'givenUp'],
      ['completed', 'left'],
      ['unknown', 'unknown'],
      ['waiting', 'waiting'],
      ['active', 'waiting'],
      ['delayed', 'waiting'],
    ])('says where a queued email is: %s, so %s', async (state, said) => {
      mockEmailQueue.getJob.mockResolvedValueOnce({
        getState: async () => state,
      });
      await expect(service.queuedEmailState('the-job')).resolves.toBe(said);
      expect(mockEmailQueue.getJob).toHaveBeenLastCalledWith('the-job');
    });

    it('does not take an email the queue does not know as gone', async () => {
      mockEmailQueue.getJob.mockResolvedValueOnce(undefined);
      await expect(service.queuedEmailState('the-job')).resolves.toBe(
        'unknown',
      );
    });

    it('takes an email out of the queue, and says when it is not, for one that is leaving', async () => {
      const remove = vi.fn().mockResolvedValue(undefined);
      mockEmailQueue.getJob.mockResolvedValue({ remove });
      await expect(service.dropQueuedEmail('the-job')).resolves.toBe(true);
      expect(mockEmailQueue.getJob).toHaveBeenLastCalledWith('the-job');
      expect(remove).toHaveBeenCalledTimes(1);

      remove.mockRejectedValue(new Error('locked'));
      await expect(service.dropQueuedEmail('the-job')).resolves.toBe(false);
      mockEmailQueue.getJob.mockResolvedValue(undefined);
      await expect(service.dropQueuedEmail('the-job')).resolves.toBe(true);
    });

    it('sends the company code to the address on the domain, in the language of the person who applies', async () => {
      mockPrisma.user.findUnique.mockResolvedValueOnce({ locale: 'en' });
      await service.sendCompanyDomainCode(
        'info@acme.es',
        '123456',
        'ana@example.com',
      );
      expect(mockPrisma.user.findUnique).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { email: 'ana@example.com' } }),
      );
      expect(mockEmailQueue.add).toHaveBeenLastCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'info@acme.es',
          subject: 'Your CircleSfera company verification code',
        }),
      );

      // Without the person's address, the language of the address itself.
      await service.sendCompanyDomainCode('info@acme.es', '123456');
      expect(mockPrisma.user.findUnique).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { email: 'info@acme.es' } }),
      );
    });

    it('sends the company decision in the person language, with the notice as its text', async () => {
      mockPrisma.user.findUnique.mockResolvedValueOnce({ locale: 'en' });
      await service.sendCompanyVerificationDecided('ana@example.com', {
        key: 'company_rejected',
        reason: 'DOCUMENTS_UNREADABLE',
      });
      expect(mockEmailQueue.add).toHaveBeenLastCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'ana@example.com',
          subject: 'Your CircleSfera company verification',
          html: expect.stringContaining('The documents could not be read.'),
        }),
      );
      await service.sendCompanyVerificationDecided('ana@example.com', {
        key: 'company_verified',
      });
      expect(mockEmailQueue.add).toHaveBeenLastCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          subject: 'Tu empresa está verificada en CircleSfera',
        }),
      );
    });

    it('enqueues the link that enrols a staff authenticator, with the link as its button', async () => {
      await service.sendStaffEnrolmentEmail(
        'staff@example.com',
        'https://admin.example.test/login?enrol=tok123',
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'staff@example.com',
          subject: 'Configura tu acceso de equipo en CircleSfera',
          html: expect.stringContaining(
            'https://admin.example.test/login?enrol=tok123',
          ),
        }),
      );
    });

    it('should enqueue a broadcast email with and without button', async () => {
      await service.sendBroadcastEmail(
        'user@example.com',
        'Special Announcement',
        'Hello World',
        'We have updates.',
        'View Updates',
        'https://circlesfera.com/updates',
      );
      await service.sendBroadcastEmail(
        'user@example.com',
        'No Button Update',
        'Quick note',
        'Just text content.',
      );
      expect(mockEmailQueue.add).toHaveBeenCalledTimes(2);
    });

    it('a newsletter to an account carries its unsubscribe link and the one-click headers', async () => {
      await service.sendBroadcastEmail(
        'user@example.com',
        'News',
        'Title',
        'Body',
        undefined,
        undefined,
        { newsletterId: 'news-1', userId: 'user-1' },
      );

      // Named, so that queued again it is still one.
      expect(mockEmailQueue.add.mock.calls[0][2]).toEqual({
        jobId: 'newsletter-news-1-user-1',
      });
      const mail = mockEmailQueue.add.mock.calls[0][1];
      expect(mail.html).toContain(
        'http://localhost:5173/newsletter/unsubscribe?token=tok.user-1',
      );
      expect(mail.headers).toEqual({
        'List-Unsubscribe':
          '<http://localhost:5173/api/v1/newsletter/unsubscribe?token=tok.user-1>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
    });

    it('counts the emails still to leave, those leaving and to be tried again included', async () => {
      mockEmailQueue.getJobCounts.mockResolvedValue({
        wait: 2,
        active: 1,
        delayed: 5,
      });
      expect(await service.waitingEmails()).toBe(8);
      expect(mockEmailQueue.getJobCounts).toHaveBeenCalledWith(
        'wait',
        'active',
        'delayed',
      );
    });

    it('a staff test copy has no account, no unsubscribe link and no headers', async () => {
      await service.sendBroadcastEmail('staff@example.com', 'S', 'T', 'B');

      const [, mail, job] = mockEmailQueue.add.mock.calls[0];
      expect(job).toBeUndefined();
      expect(mail.html).not.toContain('/newsletter/unsubscribe');
      expect(mail.headers).toBeUndefined();
    });

    it('writes the under-16 notice in the language of the account, for the caller to keep', async () => {
      mockPrisma.user.findUnique.mockResolvedValueOnce({ locale: 'es' });

      const mail = await service.underMinimumAgeMail('kid@example.com', 'Kid');

      expect(mail).toMatchObject({
        to: 'kid@example.com',
        subject: 'Tu cuenta de CircleSfera se ha desactivado',
      });
      // Not sent here: the outbox sends it with the deactivation.
      expect(mockEmailQueue.add).not.toHaveBeenCalled();
    });

    it('never writes a whole address in the logs', () => {
      expect(maskEmail('ana.lopez@example.com')).toBe('a***@example.com');
      expect(maskEmail('no-at-sign')).toBe('***');
    });

    it("sends the receipt and the decision of a notice in the notifier's language", async () => {
      await service.sendNoticeReceivedEmail(
        'ana@example.com',
        'en',
        'https://circlesfera.com/p/1',
        'ABCD1234',
      );
      await service.sendNoticeDecidedEmail(
        'ana@example.com',
        'es',
        'https://circlesfera.com/p/1',
        false,
        'Not illegal.',
      );

      expect(mockEmailQueue.add).toHaveBeenNthCalledWith(
        1,
        'send-transactional-email',
        expect.objectContaining({
          to: 'ana@example.com',
          subject: 'We received your notice of illegal content',
        }),
      );
      expect(mockEmailQueue.add).toHaveBeenNthCalledWith(
        2,
        'send-transactional-email',
        expect.objectContaining({
          subject: 'Decisión sobre tu aviso de contenido ilegal',
        }),
      );
    });

    it('uses the language of the account that owns the address', async () => {
      mockPrisma.user.findUnique.mockResolvedValueOnce({ locale: 'en' });

      await service.sendPasswordResetEmail('en@example.com', 'tok');

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: 'en@example.com' },
        select: { locale: true },
      });
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({ subject: 'Reset your CircleSfera password' }),
      );
    });

    it('falls back to the default language when the lookup fails', async () => {
      mockPrisma.user.findUnique.mockRejectedValueOnce(new Error('db down'));

      await service.sendPasswordResetEmail('x@example.com', 'tok');

      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          subject: 'Recupera tu contraseña en CircleSfera',
        }),
      );
    });

    it('should enqueue the moderation emails', async () => {
      await service.sendAccountBannedEmail('banned@example.com', 'John');
      await service.sendPostRemovedEmail('poster@example.com', 'John', 'Spam');
      await service.sendPostsRemovedEmail('poster@example.com', 'John', 12);
      await service.sendAppealDecisionEmail('appeal@example.com', 'John', true);
      await service.sendDataExportReadyEmail(
        'export@example.com',
        null,
        'https://circlesfera.com/export?token=x',
      );
      const subjects = mockEmailQueue.add.mock.calls.map(
        (call) => (call[1] as { subject: string }).subject,
      );
      expect(subjects).toEqual([
        'Tu cuenta de CircleSfera ha sido suspendida',
        'Hemos retirado una publicación tuya',
        'Hemos retirado 12 publicaciones tuyas',
        'Tu apelación ha sido aprobada',
        'Tu exportación de datos está lista',
      ]);
    });

    it('should enqueue a support reply email', async () => {
      await service.sendSupportReplyEmail(
        'support-asker@example.com',
        'Billing inquiry',
        'Here is the response line 1\nHere is line 2',
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'support-asker@example.com',
          subject: 'Re: Billing inquiry - Soporte de CircleSfera',
        }),
      );
    });

    it('links a support reply to the page of its request', async () => {
      await service.sendSupportReplyEmail(
        'support-asker@example.com',
        'Billing inquiry',
        'Here is the response',
        't-1',
      );

      const [, job] = mockEmailQueue.add.mock.calls.at(-1) as [
        string,
        { html: string },
      ];
      expect(job.html).toContain('/support/requests/t-1');
    });

    it('reminds a requester the team is waiting, with a link to the request', async () => {
      await service.sendSupportReminderEmail(
        'support-asker@example.com',
        'Billing inquiry',
        42,
        't-1',
        7,
      );

      const [, job] = mockEmailQueue.add.mock.calls.at(-1) as [
        string,
        { to: string; subject: string; html: string },
      ];
      expect(job.to).toBe('support-asker@example.com');
      expect(job.subject).toBe(
        '¿Sigues necesitando ayuda? Billing inquiry - Soporte de CircleSfera',
      );
      expect(job.html).toContain('/support/requests/t-1');
    });

    it('queues a support email with the address to answer to, and without one when there is none', async () => {
      const replyTo = 'ticket+42.0123456789abcdef@reply.example.com';

      await service.sendSupportReplyEmail(
        'a@example.com',
        'Help',
        'Fixed.',
        't-1',
        replyTo,
      );
      await service.sendSupportReminderEmail(
        'a@example.com',
        'Help',
        42,
        't-1',
        7,
        replyTo,
      );
      await service.sendSupportReplyEmail(
        'a@example.com',
        'Help',
        'Fixed.',
        't-1',
      );

      const jobs = mockEmailQueue.add.mock.calls
        .slice(-3)
        .map((call) => call[1] as { replyTo?: string; html: string });
      expect(jobs[0].replyTo).toBe(replyTo);
      expect(jobs[1].replyTo).toBe(replyTo);
      expect('replyTo' in jobs[2]).toBe(false);
      expect(jobs[0].html).toContain('Puedes responder a este correo');
      expect(jobs[2].html).not.toContain('Puedes responder a este correo');
    });

    it('writes to a requester without an account in the language of the request, never the one of an account with that address', async () => {
      mockPrisma.user.findUnique.mockClear();

      await service.sendSupportGuestReceivedEmail('ana@example.com', 'en', 42);
      await service.sendSupportGuestReplyEmail(
        'ana@example.com',
        'en',
        42,
        'You can reset your password from the sign-in page.',
      );
      await service.sendSupportGuestReminderEmail(
        'ana@example.com',
        null,
        42,
        7,
        'ticket+42.0123456789abcdef@reply.example.com',
      );

      const jobs = mockEmailQueue.add.mock.calls.slice(-3).map(
        (call) =>
          call[1] as {
            to: string;
            subject: string;
            html: string;
            replyTo?: string;
          },
      );
      expect(jobs.map((job) => job.to)).toEqual([
        'ana@example.com',
        'ana@example.com',
        'ana@example.com',
      ]);
      expect(jobs[0].subject).toBe(
        'We received your request #42 - CircleSfera Support',
      );
      expect('replyTo' in jobs[0]).toBe(false);
      expect(jobs[1].html).toContain(
        'You can reset your password from the sign-in page.',
      );
      expect(jobs[1].html).toContain('http://localhost:5173/support');
      // No language given: the default one.
      expect(jobs[2].subject).toContain('Solicitud n.º 42');
      expect(jobs[2].replyTo).toBe(
        'ticket+42.0123456789abcdef@reply.example.com',
      );
      for (const job of jobs) {
        expect(job.html).not.toContain('/support/requests/');
      }
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('tells an unmatched sender where requests are opened, with no address to answer to', async () => {
      await service.sendSupportUnmatchedEmail('mallory@example.com');

      const [, job] = mockEmailQueue.add.mock.calls.at(-1) as [
        string,
        { to: string; html: string; replyTo?: string },
      ];
      expect(job.to).toBe('mallory@example.com');
      expect(job.html).toContain('/support');
      expect('replyTo' in job).toBe(false);
    });

    it('enqueues the email of a cancelled plan', async () => {
      await service.sendPlanCancelledEmail(
        'subscriber@example.com',
        'Pro Creator',
        'ana',
        new Date('2026-11-01T00:00:00.000Z'),
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'subscriber@example.com',
          subject: 'Has cancelado tu plan Pro Creator',
        }),
      );
    });

    it('enqueues the email of a withdrawn plan, with the amount refunded', async () => {
      await service.sendPlanWithdrawnEmail(
        'subscriber@example.com',
        'Pro Creator',
        'ana',
        666,
        'eur',
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'subscriber@example.com',
          subject: 'Has desistido de tu plan Pro Creator',
          html: expect.stringMatching(/6,66\s€/),
        }),
      );
    });

    it('enqueues the email of a withdrawn plan with the part the team returns', async () => {
      await service.sendPlanWithdrawnEmail(
        'subscriber@example.com',
        'Pro Creator',
        'ana',
        400,
        'eur',
        266,
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          html: expect.stringMatching(/2,66\s€.*equipo de CircleSfera/),
        }),
      );
    });

    it('enqueues the emails of a changed plan and of one that comes', async () => {
      const change = {
        planName: 'Creator',
        username: 'ana',
        priceCents: 1499,
        currency: 'EUR',
      };
      await service.sendPlanChangedEmail('subscriber@example.com', {
        ...change,
        renewsAt: new Date('2026-12-11T00:00:00.000Z'),
        withdrawableUntil: new Date('2026-11-25T00:00:00.000Z'),
      });
      await service.sendPlanChangeComingEmail('subscriber@example.com', {
        ...change,
        nextPlanName: 'Plus',
        startsAt: new Date('2026-12-01T00:00:00.000Z'),
      });
      expect(
        mockEmailQueue.add.mock.calls.slice(-2).map(([, mail]) => mail.subject),
      ).toEqual(['Tu plan ahora es Creator', 'Tu plan cambia a Plus']);
    });

    it('enqueues the email of a resumed plan', async () => {
      await service.sendPlanResumedEmail(
        'subscriber@example.com',
        'Pro Creator',
        'ana',
        new Date('2026-11-01T00:00:00.000Z'),
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'subscriber@example.com',
          subject: 'Tu plan Pro Creator continúa',
        }),
      );
    });

    it('should enqueue a subscription receipt email', async () => {
      await service.sendSubscriptionReceipt(
        'subscriber@example.com',
        'Pro Creator',
        '$19.99/month',
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({
          to: 'subscriber@example.com',
          subject: 'Recibo de suscripción - Pro Creator',
        }),
      );
    });

    it('should log verification link in development mode', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'BREVO_API_KEY') return 'test_key';
        if (key === 'NODE_ENV') return 'development';
        return null;
      });

      const module = await Test.createTestingModule({
        providers: [
          EmailService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: PrismaService, useValue: mockPrisma },
          { provide: NewsletterUnsubscribe, useValue: newsletterTokens },
          { provide: WaitlistLeave, useValue: waitlistTokens },
          { provide: WaitlistInvitation, useValue: invitationTokens },
          {
            provide: getQueueToken(QUEUE_NAMES.EMAIL_PROCESSING),
            useValue: mockEmailQueue,
          },
        ],
      }).compile();

      const devService = module.get<EmailService>(EmailService);
      await devService.sendVerificationEmail('dev@example.com', 'devtoken');
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-transactional-email',
        expect.objectContaining({ to: 'dev@example.com' }),
      );
    });
  });

  describe('deliverMail (the actual Brevo call, invoked by EmailProcessor)', () => {
    it.each([
      ['its person takes newsletters and it was not stopped', true, true, 1],
      ['its person left meanwhile', false, true, 0],
      ['it was stopped meanwhile', true, false, 0],
    ])(
      'looks again before a newsletter leaves: %s',
      async (_, takes, goes, times) => {
        const row = (is: boolean) => (is ? { id: 'x' } : null);
        mockPrisma.user.findFirst.mockResolvedValueOnce(row(takes));
        mockPrisma.newsletter.findFirst.mockResolvedValueOnce(row(goes));

        await service.deliverMail({
          to: 'reader@example.com',
          subject: 'News',
          html: '<p>News</p>',
          newsletter: { newsletterId: 'news-1', userId: 'user-1' },
        });

        expect(mockSendTransacEmail).toHaveBeenCalledTimes(times);
      },
    );

    it('sends the address to answer to with the email, and none when there is none', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockResolvedValue({});

      await service.deliverMail({
        to: 'reply-a@example.com',
        subject: 's',
        html: '<p>h</p>',
        replyTo: 'ticket+42.0123456789abcdef@reply.example.com',
      });
      await service.deliverMail({
        to: 'reply-b@example.com',
        subject: 's',
        html: '<p>h</p>',
      });

      const [withAddress, without] =
        mBrevoInstance.transactionalEmails.sendTransacEmail.mock.calls
          .slice(-2)
          .map((call) => call[0] as { replyTo?: { email: string } });
      expect(withAddress.replyTo).toEqual({
        email: 'ticket+42.0123456789abcdef@reply.example.com',
      });
      expect('replyTo' in without).toBe(false);
    });

    it('passes the headers of an email to Brevo, and none when it has none', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockResolvedValue({});

      await service.deliverMail({
        to: 'news-a@example.com',
        subject: 's',
        html: '<p>h</p>',
        headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
      await service.deliverMail({
        to: 'news-b@example.com',
        subject: 's',
        html: '<p>h</p>',
      });

      const [withHeaders, without] =
        mBrevoInstance.transactionalEmails.sendTransacEmail.mock.calls
          .slice(-2)
          .map((call) => call[0] as { headers?: Record<string, string> });
      expect(withHeaders.headers).toEqual({
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
      expect('headers' in without).toBe(false);
    });

    it('should call Brevo with the expected payload', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockResolvedValue({});
      await service.deliverMail({
        to: 'test@example.com',
        subject: 'Subject',
        html: '<p>hi</p>',
      });
      expect(
        mBrevoInstance.transactionalEmails.sendTransacEmail,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Subject',
          to: [{ email: 'test@example.com' }],
          sender: { email: 'noreply@circlesfera.com', name: 'CircleSfera' },
        }),
      );
    });

    it('should throw (not swallow) a Brevo failure so BullMQ retries it', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockRejectedValue(
        new Error('Brevo Down'),
      );

      await expect(
        service.deliverMail({
          to: 'error@example.com',
          subject: 'x',
          html: 'y',
        }),
      ).rejects.toThrow('Brevo Down');
    });

    it('should exit early without error when BREVO_API_KEY is unset', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'BREVO_API_KEY') return undefined;
        return null;
      });
      const module = await Test.createTestingModule({
        providers: [
          EmailService,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: PrismaService, useValue: mockPrisma },
          { provide: NewsletterUnsubscribe, useValue: newsletterTokens },
          { provide: WaitlistLeave, useValue: waitlistTokens },
          { provide: WaitlistInvitation, useValue: invitationTokens },
          {
            provide: getQueueToken(QUEUE_NAMES.EMAIL_PROCESSING),
            useValue: mockEmailQueue,
          },
        ],
      }).compile();
      const devService = module.get<EmailService>(EmailService);

      // One that something is done after fails: skipped, it would count as gone.
      await expect(
        devService.deliverMail({
          to: 'must@example.com',
          subject: 'x',
          html: 'y',
          mustLeave: true,
        }),
      ).rejects.toThrow('Emails cannot leave');
      await expect(
        devService.deliverMail({
          to: 'x@example.com',
          subject: 's',
          html: 'h',
        }),
      ).resolves.toBeUndefined();
    });

    it('should enforce recipient rate limiting quota (max 5 emails per 10m window) without throwing', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockResolvedValue({});
      const recipient = 'rate-limited@example.com';
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      for (let i = 0; i < 5; i++) {
        await service.deliverMail({
          to: recipient,
          subject: `token-${i}`,
          html: 'h',
        });
      }
      expect(
        mBrevoInstance.transactionalEmails.sendTransacEmail,
      ).toHaveBeenCalledTimes(5);

      // 6th call should be suppressed due to recipient quota -- and must not throw,
      // since a suppression is not a failure worth retrying.
      await expect(
        service.deliverMail({ to: recipient, subject: 'token-6', html: 'h' }),
      ).resolves.toBeUndefined();
      expect(
        mBrevoInstance.transactionalEmails.sendTransacEmail,
      ).toHaveBeenCalledTimes(5);

      // The suppression is logged without the address or the subject, which
      // may hold what someone wrote.
      expect(JSON.stringify(warn.mock.calls)).not.toContain(recipient);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('token-6');
      warn.mockRestore();

      // A different recipient should still be allowed
      await service.deliverMail({
        to: 'other@example.com',
        subject: 'token-other',
        html: 'h',
      });
      expect(
        mBrevoInstance.transactionalEmails.sendTransacEmail,
      ).toHaveBeenCalledTimes(6);
    });

    // A requester with no account learns of an answer only by email. What
    // anyone can trigger (receipts, reminders) can fill the ceiling of an
    // inbox; an answer staff wrote by hand must still arrive.
    it('never holds back a staff answer to a requester with no account, and still holds back receipts', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockResolvedValue({});
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const recipient = 'guest@example.com';
      const queued = () =>
        mockEmailQueue.add.mock.calls.at(-1)?.[1] as Record<string, unknown>;

      for (let i = 0; i < MAX_EMAILS_PER_RECIPIENT_WINDOW; i++) {
        await service.sendSupportGuestReceivedEmail(recipient, 'en', i);
        await service.deliverMail(queued() as never);
      }
      const send = mBrevoInstance.transactionalEmails.sendTransacEmail;
      expect(send).toHaveBeenCalledTimes(MAX_EMAILS_PER_RECIPIENT_WINDOW);

      // One more receipt: held back.
      await service.sendSupportGuestReceivedEmail(recipient, 'en', 99);
      await service.deliverMail(queued() as never);
      expect(send).toHaveBeenCalledTimes(MAX_EMAILS_PER_RECIPIENT_WINDOW);

      // The answer: sent, and the mark that let it through is not sent on.
      await service.sendSupportGuestReplyEmail(
        recipient,
        'en',
        42,
        'You can reset your password from the sign-in page.',
      );
      await service.deliverMail(queued() as never);
      expect(send).toHaveBeenCalledTimes(MAX_EMAILS_PER_RECIPIENT_WINDOW + 1);
      expect(JSON.stringify(send.mock.calls.at(-1))).toContain(
        'You can reset your password from the sign-in page.',
      );
      expect(JSON.stringify(send.mock.calls.at(-1))).not.toContain(
        'outsideRecipientQuota',
      );

      // A reminder is held back like a receipt.
      await service.sendSupportGuestReminderEmail(recipient, 'en', 42, 7);
      await service.deliverMail(queued() as never);
      expect(send).toHaveBeenCalledTimes(MAX_EMAILS_PER_RECIPIENT_WINDOW + 1);
      warn.mockRestore();
    });

    it('should clean up recipientSendTimestamps when size exceeds 5000', async () => {
      mBrevoInstance.transactionalEmails.sendTransacEmail.mockResolvedValue({});
      const map = (
        service as unknown as { recipientSendTimestamps: Map<string, number[]> }
      ).recipientSendTimestamps;

      const now = Date.now();
      for (let i = 0; i < 5002; i++) {
        const ts = i % 2 === 0 ? now - 1000000 : now - 1000;
        map.set(`user${i}@example.com`, [ts]);
      }

      expect(map.size).toBe(5002);
      await service.deliverMail({
        to: 'trigger-prune@example.com',
        subject: 'Pruner',
        html: 'h',
      });
      expect(map.size).toBeLessThan(5002);
    });
  });
});
