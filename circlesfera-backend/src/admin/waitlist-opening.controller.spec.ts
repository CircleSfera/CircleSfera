import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminGuard,
  STAFF_PERMISSIONS_KEY,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { TellWaitlistDto } from './dto/tell-waitlist.dto.js';
import { WaitlistOpeningController } from './waitlist-opening.controller.js';

describe('WaitlistOpeningController', () => {
  const opening = { state: vi.fn(), tellNext: vi.fn() };
  const controller = new WaitlistOpeningController(opening as never);

  it('is for staff who may write to many people at once, and no other', () => {
    expect(
      Reflect.getMetadata('__guards__', WaitlistOpeningController),
    ).toEqual([AdminJwtAuthGuard, AdminGuard]);
    for (const route of [controller.state, controller.tellNext]) {
      expect(Reflect.getMetadata(STAFF_PERMISSIONS_KEY, route)).toEqual([
        'system',
      ]);
    }
  });

  it.each([0, 201, 1.5, undefined, '50'])(
    'refuses to write to %s people',
    async (count) => {
      const dto = Object.assign(new TellWaitlistDto(), { count });
      expect(await validate(dto)).toHaveLength(1);
    },
  );

  it('tells in the name of the member of staff who asks', async () => {
    opening.state.mockResolvedValue({ open: true });
    opening.tellNext.mockResolvedValue({ told: 2 });

    expect(await controller.state()).toEqual({ open: true });
    expect(
      await controller.tellNext({ adminId: 'admin-1' } as never, { count: 50 }),
    ).toEqual({ told: 2 });
    expect(opening.tellNext).toHaveBeenCalledWith('admin-1', 50);
  });
});
