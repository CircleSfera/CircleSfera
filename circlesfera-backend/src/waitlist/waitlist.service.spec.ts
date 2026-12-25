import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailService } from '../email/email.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService', () => {
  const findFirst = vi.fn();
  const createManyAndReturn = vi.fn();
  const deleteMany = vi.fn();
  const sendWaitlistJoinedEmail = vi.fn();
  const service = new WaitlistService(
    {
      waitlist: { findFirst, createManyAndReturn, deleteMany },
    } as unknown as PrismaService,
    { sendWaitlistJoinedEmail } as unknown as EmailService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    findFirst.mockResolvedValue(null);
  });

  it('keeps the email with its language and confirms it in that language', async () => {
    createManyAndReturn.mockResolvedValue([{ id: 'w-1' }]);
    await service.join('ana@example.com', 'en');

    expect(createManyAndReturn).toHaveBeenCalledWith({
      data: [{ email: 'ana@example.com', locale: 'en' }],
      skipDuplicates: true,
      select: { id: true },
    });
    expect(sendWaitlistJoinedEmail).toHaveBeenCalledWith({
      id: 'w-1',
      email: 'ana@example.com',
      locale: 'en',
    });
  });

  it('leaves an email that is already there as it is, in whatever case', async () => {
    findFirst.mockResolvedValue({ id: 'w-1' });
    await service.join('ana@example.com', 'es');

    expect(findFirst).toHaveBeenCalledWith({
      where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
      select: { id: true },
    });
    expect(createManyAndReturn).not.toHaveBeenCalled();
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });

  it('deletes the entry of who leaves, and nothing else', async () => {
    deleteMany.mockResolvedValue({ count: 0 });
    // Twice, or once it is gone: there is nothing to fail about.
    await expect(service.leave('w-1')).resolves.toBe(undefined);
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: 'w-1' } });
  });

  it('writes once to an email sent twice at the same moment', async () => {
    createManyAndReturn.mockResolvedValue([]);
    await expect(service.join('ana@example.com', 'es')).resolves.toBe(
      undefined,
    );
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });
});
