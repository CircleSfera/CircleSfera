import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AbuseModule } from '../abuse/abuse.module.js';
import {
  getRegisterQueueOptions,
  QUEUE_NAMES,
} from '../common/constants/queue-policy.constants.js';
import { EmailModule } from '../email/email.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { WaitlistModule } from '../waitlist/waitlist.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AuthSessionsService } from './auth-sessions.service.js';
import { PasskeyController } from './passkey/passkey.controller.js';
import { PasskeyModule } from './passkey/passkey.module.js';
import { PasswordsService } from './passwords.service.js';
import { RegistrationService } from './registration.service.js';
import { SignInsController } from './sign-ins/sign-ins.controller.js';
import { SignInsService } from './sign-ins/sign-ins.service.js';
import { JwtStrategy } from './strategies/jwt.strategy.js';
import { TwoFactorController } from './two-factor/two-factor.controller.js';
import { TwoFactorModule } from './two-factor/two-factor.module.js';

@Module({
  imports: [
    PrismaModule,
    JwtModule.register({}),
    EmailModule,
    WaitlistModule,
    AbuseModule,
    PasskeyModule,
    TwoFactorModule,
    BullModule.registerQueue(
      getRegisterQueueOptions(QUEUE_NAMES.USERS_PROCESSING),
    ),
  ],
  // A passkey sign-in opens a session, so its controller is here, beside the
  // service that opens it. The passkey module holds services only.
  controllers: [
    AuthController,
    PasskeyController,
    SignInsController,
    TwoFactorController,
  ],
  providers: [
    AuthService,
    AuthSessionsService,
    JwtStrategy,
    PasswordsService,
    RegistrationService,
    SignInsService,
  ],
  exports: [AuthSessionsService],
})
export class AuthModule {}
