import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AdCampaignsModule } from '../ad-campaigns/ad-campaigns.module.js';
import { EmailModule } from '../email/email.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProfileStrikesModule } from '../strikes/profile-strikes.module.js';
import { TrustModule } from '../trust/trust.module.js';
import { AppealsController } from './appeals.controller.js';
import { AppealsService } from './appeals.service.js';

@Module({
  imports: [
    PrismaModule,
    ConfigModule,
    EmailModule,
    NotificationsModule,
    ProfileStrikesModule,
    TrustModule,
    AdCampaignsModule,
    JwtModule.register({}),
  ],
  controllers: [AppealsController],
  providers: [AppealsService],
})
export class AppealsModule {}
