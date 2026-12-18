import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { HealthController } from './health/health.controller.js';
import { HostConfigModule } from './host/host.config.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  // The host contracts themselves (host/host.module.ts) come with the ticket
  // services that use them and decide the organization of a request; their
  // settings are read now, so a missing key stops the start already.
  imports: [PrismaModule, AuthModule, HostConfigModule],
  controllers: [HealthController],
})
export class AppModule {}
