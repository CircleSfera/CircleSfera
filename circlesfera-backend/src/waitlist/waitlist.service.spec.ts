import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailService } from '../email/email.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService', () => {
  const createMany = vi.fn();
  const sendWaitlistJoinedEmail = vi.fn();
  const service = new WaitlistService(
    { waitlist: { createMany } } as unknown as PrismaService,
    { sendWaitlistJoinedEmail } as unknown as EmailService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the email with its language and confirms it in that language', async () => {
    createMany.mockResolvedValue({ count: 1 });
    await service.join('ana@example.com', 'en');

    expect(createMany).toHaveBeenCalledWith({
      data: [{ email: 'ana@example.com', locale: 'en' }],
      skipDuplicates: true,
    });
    expect(sendWaitlistJoinedEmail).toHaveBeenCalledWith(
      'ana@example.com',
      'en',
    );
  });

  it('does not write again to an email that is already on the list', async () => {
    createMany.mockResolvedValue({ count: 0 });
    await expect(service.join('ana@example.com', 'es')).resolves.toBe(
      undefined,
    );
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });
});
