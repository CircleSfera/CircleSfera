import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailService } from '../email/email.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService', () => {
  const findFirst = vi.fn();
  const createMany = vi.fn();
  const updateMany = vi.fn();
  const $executeRaw = vi.fn();
  const sendWaitlistJoinedEmail = vi.fn();
  const service = new WaitlistService(
    {
      waitlist: { findFirst, createMany, updateMany },
      $executeRaw,
    } as unknown as PrismaService,
    { sendWaitlistJoinedEmail } as unknown as EmailService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    findFirst.mockResolvedValue(null);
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

  it('leaves an email that is already there as it is, in whatever case', async () => {
    findFirst.mockResolvedValue({ id: 'w-1', toldOpenAt: null });
    await service.join('ana@example.com', 'es');

    expect(findFirst).toHaveBeenCalledWith({
      where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
      select: { id: true, toldOpenAt: true },
    });
    expect(createMany).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });

  it('tells again, the next time, one who joins after having been told', async () => {
    findFirst.mockResolvedValue({ id: 'w-1', toldOpenAt: new Date() });
    await service.join('ana@example.com', 'es');

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'w-1' },
      data: { toldOpenAt: null },
    });
    expect(createMany).not.toHaveBeenCalled();
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });

  it('takes off the address of the link, and fails about nothing once it is gone', async () => {
    $executeRaw.mockResolvedValue(0);
    await expect(service.leave('hash-1')).resolves.toBe(undefined);
    const [sql, ...values] = $executeRaw.mock.calls[0];
    expect(sql.join('?')).toMatch(/DELETE FROM "waitlist"\s+WHERE .* = \?$/);
    expect(values).toEqual(['hash-1']);
  });

  it('writes once to an email sent twice at the same moment', async () => {
    createMany.mockResolvedValue({ count: 0 });
    await expect(service.join('ana@example.com', 'es')).resolves.toBe(
      undefined,
    );
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });
});
