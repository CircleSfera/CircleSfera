import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EmailModule } from '../email/email.module.js';
import { CircleSferaHelpdeskHostModule } from '../helpdesk-host/circlesfera-helpdesk-host.module.js';
import { HelpdeskIntegrationController } from './helpdesk-integration.controller.js';
import { HostNoticeOnce } from './host-notice-once.js';
import { HostRefusalLog } from './host-refusal-log.js';
import { HelpdeskHostSignatureGuard } from './host-signature.guard.js';

/**
 * Where the Help Desk, as a product of its own, calls CircleSfera as its
 * host: the routes of the host contracts, signed by the Help Desk, answered
 * by CircleSfera's implementations of them. Until the signing secret is set
 * (HELPDESK_HOST_SIGNING_SECRET) every route answers 404.
 */
@Module({
  imports: [ConfigModule, EmailModule, CircleSferaHelpdeskHostModule],
  controllers: [HelpdeskIntegrationController],
  providers: [HelpdeskHostSignatureGuard, HostNoticeOnce, HostRefusalLog],
})
export class HelpdeskIntegrationModule {}
