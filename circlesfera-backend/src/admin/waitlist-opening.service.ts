import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WaitlistInviter } from '../waitlist/waitlist-inviter.service.js';

/**
 * The team tells those still waiting that they can create their account,
 * sooner than the daily run would.
 */
@Injectable()
export class WaitlistOpeningService {
  private readonly logger = new Logger(WaitlistOpeningService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WaitlistInviter) private readonly inviter: WaitlistInviter,
  ) {}

  /** Whether sign-ups are open to everyone, and who is still to be told. */
  async state() {
    const [open, waiting] = await Promise.all([
      this.inviter.isOpen(),
      this.inviter.waiting(),
    ]);
    return { open, waiting };
  }

  /** Tells as many of the next ones, and records how many were told. */
  async tellNext(adminId: string, count: number) {
    if (!this.inviter.sends) {
      throw AppException.Conflict(
        ErrorCode.EMAIL_SENDING_OFF,
        'Emails are not being sent',
      );
    }
    const open = await this.inviter.isOpen();
    const { told, failed } = await this.inviter.tellNext(count, open);
    if (told > 0) await this.record(adminId, told, open);
    return { told, failed, waiting: await this.inviter.waiting() };
  }

  // A record that cannot be written does not make it look as if nobody had
  // been told: pressed again, it would write to the next ones.
  private async record(
    adminId: string,
    told: number,
    open: boolean,
  ): Promise<void> {
    try {
      await this.prisma.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.WAITLIST_TOLD_OPEN,
          targetType: 'waitlist',
          targetId: 'GLOBAL',
          // How many, never who.
          details: `${open ? 'Told' : 'Invited'}: ${told}`,
        },
      });
    } catch (error) {
      this.logger.error(`Not in the audit log: ${told} told`, error);
    }
  }
}
