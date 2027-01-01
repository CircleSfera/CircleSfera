import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import {
  getRegisterQueueOptions,
  QUEUE_NAMES,
} from '../common/constants/queue-policy.constants.js';
import { AccountEmailsService } from './account-emails.service.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import { ListEmailsService } from './list-emails.service.js';
import { ModerationEmailsService } from './moderation-emails.service.js';
import { NewsletterUnsubscribe } from './newsletter-unsubscribe.js';
import { PlanEmailsService } from './plan-emails.service.js';
import { EmailProcessor } from './processors/email.processor.js';
import { SupportEmailsService } from './support-emails.service.js';
import { WaitlistInvitation, WaitlistLeave } from './waitlist-leave.js';

@Module({
  imports: [
    BullModule.registerQueue(
      getRegisterQueueOptions(QUEUE_NAMES.EMAIL_PROCESSING),
    ),
  ],
  providers: [
    AccountEmailsService,
    ListEmailsService,
    ModerationEmailsService,
    SupportEmailsService,
    PlanEmailsService,
    EmailDeliveryService,
    EmailProcessor,
    NewsletterUnsubscribe,
    WaitlistLeave,
    WaitlistInvitation,
  ],
  exports: [
    AccountEmailsService,
    ListEmailsService,
    ModerationEmailsService,
    SupportEmailsService,
    PlanEmailsService,
    EmailDeliveryService,
    NewsletterUnsubscribe,
    WaitlistLeave,
    WaitlistInvitation,
  ],
})
export class EmailModule {}
