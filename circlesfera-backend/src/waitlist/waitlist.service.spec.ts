import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WaitlistInvitation } from '../email/waitlist-leave.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService', () => {
  const findFirst = vi.fn();
  const createMany = vi.fn();
  const $executeRaw = vi.fn();
  const $queryRaw = vi.fn();
  const service = new WaitlistService(
    {
      waitlist: { findFirst, createMany },
      $executeRaw,
      $queryRaw,
    } as unknown as PrismaService,
    {
      verify: (token: unknown) => (token === 'genuine' ? 'hash-1' : null),
    } as unknown as WaitlistInvitation,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    findFirst.mockReset();
    findFirst.mockResolvedValue(null);
  });

  it('keeps the email with its language and says it is to be invited', async () => {
    const ana = { id: 'w-1', email: 'ana@example.com', locale: 'en' };
    findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(ana);
    expect(await service.join('ana@example.com', 'en')).toEqual(ana);

    expect(createMany).toHaveBeenCalledWith({
      data: [{ email: 'ana@example.com', locale: 'en' }],
      skipDuplicates: true,
    });
  });

  it('keeps one that is already there, in whatever case, to be invited again', async () => {
    const ana = { id: 'w-1', email: 'Ana@example.com', locale: 'en' };
    findFirst.mockResolvedValue(ana);
    expect(await service.join('ana@example.com', 'es')).toEqual(ana);

    expect(findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { email: { in: ['ana@example.com'], mode: 'insensitive' } },
      select: { id: true, email: true, locale: true },
    });
    expect(createMany).not.toHaveBeenCalled();
    // One marked as registered with no account waits again.
    const [sql, id, noAccount] = $executeRaw.mock.calls[0];
    expect(sql.join('?')).toContain(`SET "status" = 'VALID'`);
    expect(id).toBe('w-1');
    expect(noAccount.sql).toContain('NOT EXISTS (SELECT 1 FROM "users"');
  });

  it('writes in the language they ask in to one who has none', async () => {
    const eva = { id: 'w-2', email: 'eva@example.com', locale: null };
    findFirst.mockResolvedValue(eva);
    expect(await service.join('eva@example.com', 'en')).toEqual({
      ...eva,
      locale: 'en',
    });
  });

  it('writes to nobody when the entry is gone meanwhile', async () => {
    expect(await service.join('ana@example.com', 'en')).toBeNull();
    expect(createMany).toHaveBeenCalledTimes(1);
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
});
