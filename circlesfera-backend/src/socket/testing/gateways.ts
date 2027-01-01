import type { ConfigService } from '@nestjs/config';
import type { WebrtcSignalingService } from '../../webrtc/webrtc-signaling.service.js';
import { AppGateway } from '../app.gateway.js';
import { CallsGateway } from '../calls.gateway.js';
import { ChatGateway } from '../chat.gateway.js';
import { LiveGateway } from '../live.gateway.js';
import type { RealtimeServer } from '../realtime-gateway.js';
import type { ChatRealtimeService } from '../services/chat-realtime.service.js';
import type { LiveRealtimeService } from '../services/live-realtime.service.js';
import type { SocketAuthService } from '../services/socket-auth.service.js';
import type { SocketPresenceService } from '../services/socket-presence.service.js';

/** The parts of the realtime channel, joined as the module joins them. */
export function realtimeGateways(
  server: unknown,
  services: {
    auth?: unknown;
    presence?: unknown;
    chat?: unknown;
    calls?: unknown;
    live?: unknown;
    config?: unknown;
  },
) {
  const webrtc = services.calls as WebrtcSignalingService;
  const calls = new CallsGateway(webrtc);
  const live = new LiveGateway(services.live as LiveRealtimeService);
  const chat = new ChatGateway(services.chat as ChatRealtimeService);
  const app = new AppGateway(
    calls,
    live,
    services.auth as SocketAuthService,
    services.presence as SocketPresenceService,
    webrtc,
    services.config as ConfigService | undefined,
  );
  for (const part of [app, calls, chat, live]) {
    part.server = server as RealtimeServer;
  }
  return { app, calls, chat, live };
}
