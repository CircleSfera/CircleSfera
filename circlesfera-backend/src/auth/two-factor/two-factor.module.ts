import { Module } from '@nestjs/common';
import { EmailModule } from '../../email/email.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { TwoFactorController } from './two-factor.controller.js';
import { TwoFactorService } from './two-factor.service.js';

@Module({
  imports: [PrismaModule, EmailModule],
  controllers: [TwoFactorController],
  providers: [TwoFactorService],
  exports: [TwoFactorService],
})
export class TwoFactorModule {}
