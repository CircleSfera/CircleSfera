import { type DynamicModule, Module, type Type } from '@nestjs/common';
import {
  ACCOUNT_CARD_PROVIDER,
  AGENT_DIRECTORY,
  HANDOVER_GATEWAY,
  REQUESTER_DIRECTORY,
  REQUESTER_NOTIFIER,
  SERVICE_LEVEL_PROVIDER,
  STAFF_ACTION_LOG,
  TEAM_CHANNEL,
} from './helpdesk-host.contracts.js';
import { HostConfigModule } from './host.config.js';
import { HostClient } from './host-client.js';
import { HostNoticeWorker } from './host-notice-worker.js';
import {
  HostNoticeOutbox,
  HostNotices,
  HttpRequesterNotifier,
  HttpStaffActionLog,
  HttpTeamChannel,
} from './host-notices.js';
import {
  HostCaller,
  HostEndpoints,
  HttpAccountCardProvider,
  HttpAgentDirectory,
  HttpHandoverGateway,
  HttpRequesterDirectory,
  HttpServiceLevelProvider,
} from './http-host-contracts.js';

@Module({})
export class HostModule {}

/**
 * The host contracts, as calls to the endpoint each organization
 * configures: the ones that ask the host something are called at once; the
 * notices are kept in an outbox and sent by a worker that runs while the
 * module does. Which organization is asked or told comes from the
 * ORGANIZATION_SCOPE the given module exports, decided from who is signed
 * in; the database comes from the global PrismaModule.
 */
export function hostModule(
  scope: Type<unknown> | DynamicModule,
): DynamicModule {
  return {
    module: HostModule,
    imports: [HostConfigModule, scope],
    providers: [
      { provide: HostClient, useFactory: () => new HostClient() },
      HostEndpoints,
      HostCaller,
      HostNoticeOutbox,
      HostNotices,
      HostNoticeWorker,
      { provide: REQUESTER_DIRECTORY, useClass: HttpRequesterDirectory },
      { provide: AGENT_DIRECTORY, useClass: HttpAgentDirectory },
      { provide: SERVICE_LEVEL_PROVIDER, useClass: HttpServiceLevelProvider },
      { provide: ACCOUNT_CARD_PROVIDER, useClass: HttpAccountCardProvider },
      { provide: HANDOVER_GATEWAY, useClass: HttpHandoverGateway },
      { provide: REQUESTER_NOTIFIER, useClass: HttpRequesterNotifier },
      { provide: TEAM_CHANNEL, useClass: HttpTeamChannel },
      { provide: STAFF_ACTION_LOG, useClass: HttpStaffActionLog },
    ],
    exports: [
      REQUESTER_DIRECTORY,
      AGENT_DIRECTORY,
      SERVICE_LEVEL_PROVIDER,
      ACCOUNT_CARD_PROVIDER,
      HANDOVER_GATEWAY,
      REQUESTER_NOTIFIER,
      TEAM_CHANNEL,
      STAFF_ACTION_LOG,
      HostNoticeOutbox,
    ],
  };
}
