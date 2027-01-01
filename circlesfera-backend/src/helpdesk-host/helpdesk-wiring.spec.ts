import { Global, Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { REDIS_CLIENT } from '../common/redis/redis.module.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { NewsletterUnsubscribe } from '../email/newsletter-unsubscribe.js';
import { WaitlistInvitation, WaitlistLeave } from '../email/waitlist-leave.js';
import { helpdeskFor } from '../helpdesk/helpdesk.module.js';
import { HelpdeskStore } from '../helpdesk/helpdesk.store.js';
import { HelpdeskAgentController } from '../helpdesk/helpdesk-agent.controller.js';
import { HelpdeskDataPort } from '../helpdesk/helpdesk-data.port.js';
import { HelpdeskGuestLimit } from '../helpdesk/helpdesk-guest-limit.js';
import { HelpdeskRequesterController } from '../helpdesk/helpdesk-requester.controller.js';
import { HelpdeskTicketsService } from '../helpdesk/helpdesk-tickets.service.js';
import { HelpdeskIntegrationController } from '../helpdesk-integration/helpdesk-integration.controller.js';
import { HelpdeskIntegrationModule } from '../helpdesk-integration/helpdesk-integration.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SlackModule } from '../slack/slack.module.js';
import { SlackService } from '../slack/slack.service.js';
import { BrevoInboundController } from './brevo-inbound.controller.js';
import { CircleSferaHelpdeskHostModule } from './circlesfera-helpdesk-host.module.js';
import { GuestSupportController } from './guest-support.controller.js';

// The internal channel brings in queues and outside services; here only its
// place in the wiring matters.
@Module({
  providers: [{ provide: SlackService, useValue: {} }],
  exports: [SlackService],
})
class QuietSlackModule {}

// The bot check and the Redis client come from global modules of the
// application.
@Global()
@Module({
  providers: [
    { provide: TurnstileService, useValue: {} },
    { provide: REDIS_CLIENT, useValue: {} },
  ],
  exports: [TurnstileService, REDIS_CLIENT],
})
class QuietGlobalsModule {}

// The Help Desk plugged into CircleSfera: every contract it asks for is
// provided by the host module, so the application can start.
describe('Help Desk wired to its CircleSfera host', () => {
  it('resolves the store, the tickets service and both controllers', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        EventEmitterModule.forRoot(),
        QuietGlobalsModule,
        helpdeskFor(CircleSferaHelpdeskHostModule),
        HelpdeskIntegrationModule,
      ],
    })
      .overrideModule(SlackModule)
      .useModule(QuietSlackModule)
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(EmailDeliveryService)
      .useValue({})
      .overrideProvider(AccountEmailsService)
      .useValue({})
      .overrideProvider(WaitlistLeave)
      .useValue({})
      .overrideProvider(WaitlistInvitation)
      .useValue({})
      .overrideProvider(NewsletterUnsubscribe)
      .useValue({})
      .compile();

    expect(moduleRef.get(HelpdeskTicketsService)).toBeInstanceOf(
      HelpdeskTicketsService,
    );
    expect(moduleRef.get(HelpdeskStore)).toBeInstanceOf(HelpdeskStore);
    // What the rest of the product may ask is reachable from outside.
    expect(moduleRef.get(HelpdeskDataPort, { strict: false })).toBeInstanceOf(
      HelpdeskDataPort,
    );
    expect(moduleRef.get(HelpdeskRequesterController)).toBeDefined();
    expect(moduleRef.get(HelpdeskAgentController)).toBeDefined();
    // The route of the mail provider reaches the Help Desk through its port.
    expect(moduleRef.get(BrevoInboundController)).toBeDefined();
    // So does the form of who cannot sign in.
    expect(moduleRef.get(GuestSupportController)).toBeDefined();
    // And its limit, without which no request without an account is taken.
    expect(moduleRef.get(HelpdeskGuestLimit)).toBeInstanceOf(
      HelpdeskGuestLimit,
    );
    // The routes the Help Desk calls as a product of its own reach the same
    // implementations of the contracts.
    expect(
      moduleRef.get(HelpdeskIntegrationController, { strict: false }),
    ).toBeInstanceOf(HelpdeskIntegrationController);
    // No settings here: email in is off.
    expect(
      moduleRef.get(HelpdeskDataPort, { strict: false }).emailInEnabled(),
    ).toBe(false);
    await moduleRef.close();
  });
});
