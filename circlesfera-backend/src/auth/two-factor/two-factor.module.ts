import { Module } from '@nestjs/common';
import { EmailModule } from '../../email/email.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { TwoFactorController } from './two-factor.controller.js';
import { TwoFactorService } from './two-factor.service.js';
import { TwoFactorTries } from './two-factor-tries.js';

@Module({
  imports: [PrismaModule, EmailModule],
  controllers: [TwoFactorController],
  providers: [TwoFactorService, TwoFactorTries],
  exports: [TwoFactorService, TwoFactorTries],
})
export class TwoFactorModule {}
