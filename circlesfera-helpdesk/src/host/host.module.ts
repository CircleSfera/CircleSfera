import { type DynamicModule, Module, type Type } from '@nestjs/common';
import {
  ACCOUNT_CARD_PROVIDER,
  AGENT_DIRECTORY,
  HANDOVER_GATEWAY,
  REQUESTER_DIRECTORY,
  SERVICE_LEVEL_PROVIDER,
} from './helpdesk-host.contracts.js';
import { HostConfigModule } from './host.config.js';
import { HostClient } from './host-client.js';
import {
  HostCaller,
  HttpAccountCardProvider,
  HttpAgentDirectory,
  HttpHandoverGateway,
  HttpRequesterDirectory,
  HttpServiceLevelProvider,
} from './http-host-contracts.js';

@Module({})
export class HostModule {}

/**
 * The host contracts that ask the host something, as calls to the endpoint
 * each organization configures. Which organization is asked comes from the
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
      HostCaller,
      { provide: REQUESTER_DIRECTORY, useClass: HttpRequesterDirectory },
      { provide: AGENT_DIRECTORY, useClass: HttpAgentDirectory },
      { provide: SERVICE_LEVEL_PROVIDER, useClass: HttpServiceLevelProvider },
      { provide: ACCOUNT_CARD_PROVIDER, useClass: HttpAccountCardProvider },
      { provide: HANDOVER_GATEWAY, useClass: HttpHandoverGateway },
    ],
    exports: [
      REQUESTER_DIRECTORY,
      AGENT_DIRECTORY,
      SERVICE_LEVEL_PROVIDER,
      ACCOUNT_CARD_PROVIDER,
      HANDOVER_GATEWAY,
    ],
  };
}
