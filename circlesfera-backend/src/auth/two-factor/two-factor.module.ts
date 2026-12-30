import { Module } from '@nestjs/common';
import { EmailModule } from '../../email/email.module.js';
import { NotificationsModule } from '../../notifications/notifications.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { PasswordChangeLimit } from '../password-change-limit.js';
import { SignInNotices } from '../sign-in-notices.js';
import { SecondStepResetController } from './second-step-reset.controller.js';
import { SecondStepResetService } from './second-step-reset.service.js';
import { SecondStepResetDueService } from './second-step-reset-due.service.js';
import { TwoFactorController } from './two-factor.controller.js';
import { TwoFactorService } from './two-factor.service.js';
import { TwoFactorTries } from './two-factor-tries.js';

@Module({
  imports: [PrismaModule, EmailModule, NotificationsModule],
  controllers: [TwoFactorController, SecondStepResetController],
  providers: [
    TwoFactorService,
    TwoFactorTries,
    PasswordChangeLimit,
    SignInNotices,
    SecondStepResetService,
    SecondStepResetDueService,
  ],
  exports: [
    TwoFactorService,
    TwoFactorTries,
    PasswordChangeLimit,
    SignInNotices,
    SecondStepResetService,
  ],
})
export class TwoFactorModule {}
