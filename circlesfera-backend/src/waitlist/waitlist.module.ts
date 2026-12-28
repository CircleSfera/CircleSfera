import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { WaitlistController } from './waitlist.controller.js';
import { WaitlistService } from './waitlist.service.js';
import { WaitlistInviter } from './waitlist-inviter.service.js';

@Module({
  imports: [PrismaModule, EmailModule],
  controllers: [WaitlistController],
  providers: [WaitlistService, WaitlistInviter],
  exports: [WaitlistService, WaitlistInviter],
})
export class WaitlistModule {}
