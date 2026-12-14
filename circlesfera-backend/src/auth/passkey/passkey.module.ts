import { forwardRef, Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth.module.js';
import { ExpiredPasskeyChallengesService } from './expired-passkey-challenges.service.js';
import { PasskeyController } from './passkey.controller.js';
import { PasskeyService } from './passkey.service.js';

@Module({
  imports: [PrismaModule, forwardRef(() => AuthModule)],
  controllers: [PasskeyController],
  providers: [PasskeyService, ExpiredPasskeyChallengesService],
  exports: [PasskeyService],
})
export class PasskeyModule {}
