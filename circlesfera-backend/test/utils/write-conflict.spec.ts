import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { retryOnWriteConflict } from './write-conflict.js';

const conflict = () =>
  new Prisma.PrismaClientKnownRequestError(
    'Transaction failed due to a write conflict or a deadlock.',
    { code: 'P2034', clientVersion: 'test' },
  );

describe('retryOnWriteConflict', () => {
  it('tries again after a write conflict or a deadlock', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(conflict())
      .mockResolvedValueOnce({ count: 3 });

    await expect(retryOnWriteConflict(write)).resolves.toEqual({ count: 3 });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('gives up after the attempts it is given', async () => {
    const write = vi.fn().mockRejectedValue(conflict());

    await expect(retryOnWriteConflict(write, 2)).rejects.toMatchObject({
      code: 'P2034',
    });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('never tries again after any other error', async () => {
    const write = vi.fn().mockRejectedValue(new Error('no such table'));

    await expect(retryOnWriteConflict(write)).rejects.toThrow('no such table');
    expect(write).toHaveBeenCalledTimes(1);
  });
});
