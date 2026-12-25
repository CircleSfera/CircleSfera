import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailService } from '../email/email.service.js';
import type { WaitlistInvitation } from '../email/waitlist-leave.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService', () => {
  const findFirst = vi.fn();
  const createMany = vi.fn();
  const updateMany = vi.fn();
  const $executeRaw = vi.fn();
  const $queryRaw = vi.fn();
  const sendWaitlistJoinedEmail = vi.fn();
  const service = new WaitlistService(
    {
      waitlist: { findFirst, createMany, updateMany },
      $executeRaw,
      $queryRaw,
    } as unknown as PrismaService,
    { sendWaitlistJoinedEmail } as unknown as EmailService,
    {
      verify: (token: unknown) => (token === 'genuine' ? 'hash-1' : null),
    } as unknown as WaitlistInvitation,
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
      select: { id: true, email: true, toldOpenAt: true },
    });
    expect(createMany).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });

  it('tells again, the next time, one who joins after having been told', async () => {
    const there = {
      id: 'w-1',
      email: 'ana@example.com',
      toldOpenAt: new Date(),
    };
    findFirst.mockResolvedValue(there);
    updateMany.mockResolvedValue({ count: 1 });
    await service.join('ana@example.com', 'es');

    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: there,
      data: { toldOpenAt: null },
    });
    expect(createMany).not.toHaveBeenCalled();
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });

  it('looks again when the entry changed meanwhile, and joins if it is of another', async () => {
    findFirst
      .mockResolvedValueOnce({
        id: 'w-1',
        email: 'ana@example.com',
        toldOpenAt: new Date(),
      })
      .mockResolvedValueOnce(null);
    updateMany.mockResolvedValue({ count: 0 });
    createMany.mockResolvedValue({ count: 1 });
    await service.join('ana@example.com', 'es');

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(sendWaitlistJoinedEmail).toHaveBeenCalledTimes(1);
  });

  it('takes off the address of the link, and fails about nothing once it is gone', async () => {
    $executeRaw.mockResolvedValue(0);
    await expect(service.leave('hash-1')).resolves.toBe(undefined);
    const [sql, ...values] = $executeRaw.mock.calls[0];
    expect(sql.join('?')).toMatch(/DELETE FROM "waitlist"\s+WHERE .* = \?$/);
    expect(values).toEqual(['hash-1']);
  });

  it('says whom a link invites while they wait, and nobody otherwise', async () => {
    $queryRaw.mockResolvedValueOnce([{ email: 'Ana@example.com' }]);
    expect(await service.invitedEmail('genuine')).toBe('Ana@example.com');
    expect($queryRaw.mock.lastCall?.at(-1)).toBe('hash-1');

    // Left the list, or has its account.
    $queryRaw.mockResolvedValueOnce([]);
    expect(await service.invitedEmail('genuine')).toBeNull();

    $queryRaw.mockClear();
    expect(await service.invitedEmail('forged')).toBeNull();
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it('writes once to an email sent twice at the same moment', async () => {
    createMany.mockResolvedValue({ count: 0 });
    await expect(service.join('ana@example.com', 'es')).resolves.toBe(
      undefined,
    );
    expect(sendWaitlistJoinedEmail).not.toHaveBeenCalled();
  });
});
