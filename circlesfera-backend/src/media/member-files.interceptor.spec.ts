import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { defer, firstValueFrom, from } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import type { MediaAuthService } from './media-auth.service.js';
import { MemberFilesInterceptor } from './member-files.interceptor.js';

const OPEN = '/uploads/open.jpg';
const CLOSED = '/uploads/closed.jpg';

describe('MemberFilesInterceptor', () => {
  const mayMemberUse = vi.fn(async (address: string) => address === OPEN);
  const interceptor = new MemberFilesInterceptor({
    mayMemberUse,
  } as unknown as MediaAuthService);
  // The Profile owns every file: only the member's own limits can refuse one.
  const storedFiles = new StoredFilesService(
    {
      storedFile: {
        count: async (q: { where: { key: { in: [] } } }) =>
          q.where.key.in.length,
      },
    } as never,
    {} as never,
    { ownsUrl: () => true } as never,
  );
  // A route that attaches a file, and does something else first.
  const attaching = (address: string): CallHandler => ({
    handle: () =>
      defer(() =>
        from(
          (async () => {
            await new Promise((resolve) => setImmediate(resolve));
            await storedFiles.assertOwnedBy('shop', [address]);
            return 'attached';
          })(),
        ),
      ),
  });
  const run = (
    user: Record<string, string> | undefined,
    address: string,
    type = 'http',
  ) =>
    firstValueFrom(
      interceptor.intercept(
        {
          getType: () => type,
          switchToHttp: () => ({ getRequest: () => ({ user }) }),
        } as unknown as ExecutionContext,
        attaching(address),
      ),
    );
  const MEMBER = { userId: 'editor', profileId: 'shop', memberRole: 'EDITOR' };

  it('refuses a team member a file they may not open, as one that is not theirs, wherever it is attached', async () => {
    await expect(run(MEMBER, CLOSED)).rejects.toMatchObject({
      errorCode: 'FILE_NOT_OWNED',
      status: 400,
    });
    expect(mayMemberUse).toHaveBeenCalledWith(CLOSED, MEMBER);
    await expect(run(MEMBER, OPEN)).resolves.toBe('attached');
  });

  it('asks nothing of a session on a Profile of its own, of none, or of what is no request', async () => {
    mayMemberUse.mockClear();
    const owner = { userId: 'owner', profileId: 'shop' };
    // One after a member's: the limits of a request end with it.
    await run(MEMBER, OPEN);
    mayMemberUse.mockClear();
    await expect(run(owner, CLOSED)).resolves.toBe('attached');
    await expect(run(undefined, CLOSED)).resolves.toBe('attached');
    await expect(run(MEMBER, CLOSED, 'ws')).resolves.toBe('attached');
    expect(mayMemberUse).not.toHaveBeenCalled();
  });

  it('keeps each request to its own person while several are served at once', async () => {
    const answers = await Promise.allSettled([
      run(MEMBER, CLOSED),
      run({ userId: 'owner', profileId: 'shop' }, CLOSED),
      run(MEMBER, OPEN),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
  });
});
