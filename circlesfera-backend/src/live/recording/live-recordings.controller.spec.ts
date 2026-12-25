import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentUserData } from '../../auth/decorators/current-user.decorator.js';
import { EmailVerifiedGuard } from '../../auth/guards/email-verified.guard.js';
import { LiveRecordingsController } from './live-recordings.controller.js';
import type { LiveRecordingsService } from './live-recordings.service.js';

describe('LiveRecordingsController', () => {
  const recordings = {
    listArchive: vi.fn(async () => []),
    getOwn: vi.fn(async () => ({})),
    publish: vi.fn(async () => ({ publishedAt: new Date() })),
    remove: vi.fn(async () => ({ success: true })),
  };
  const controller = new LiveRecordingsController(
    recordings as unknown as LiveRecordingsService,
  );
  const user = { userId: 'u1', profileId: 'p1' } as CurrentUserData;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('asks for a verified email to share, as to make any post', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, controller.publish)).toEqual([
      EmailVerifiedGuard,
    ]);
  });

  it("acts for the session's Profile only", async () => {
    await controller.listArchive(user);
    expect(recordings.listArchive).toHaveBeenCalledWith('p1');

    await controller.getOwn(user, 's1');
    expect(recordings.getOwn).toHaveBeenCalledWith('p1', 's1');

    await controller.publish(user, 's1', { caption: 'Thanks' });
    expect(recordings.publish).toHaveBeenCalledWith('p1', 's1', 'Thanks');

    await controller.remove(user, 's1');
    expect(recordings.remove).toHaveBeenCalledWith('p1', 's1');
  });
});
