import { forwardRef, Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth.module.js';
import { SignInProofs } from '../sign-ins/sign-in-proofs.js';
import { TwoFactorModule } from '../two-factor/two-factor.module.js';
import { ExpiredPasskeyChallengesService } from './expired-passkey-challenges.service.js';
import { PasskeyController } from './passkey.controller.js';
import { PasskeyService } from './passkey.service.js';

@Module({
  imports: [PrismaModule, TwoFactorModule, forwardRef(() => AuthModule)],
  controllers: [PasskeyController],
  providers: [PasskeyService, SignInProofs, ExpiredPasskeyChallengesService],
  exports: [PasskeyService, SignInProofs],
})
export class PasskeyModule {}
