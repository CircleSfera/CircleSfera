import type { SocketWithAuth } from './realtime-gateway.js';

/**
 * Whether this connection is in the room of a live: let in by `live:join`,
 * which asks whether the Profile may watch it, and not taken out of it since
 * by the server (a live hidden from them while a guest in a block with them
 * is on air). The room itself is read, as the server takes connections out
 * of it on every instance.
 */
export function inLiveRoom(client: SocketWithAuth, streamId: string): boolean {
  return (
    (client.data?.liveStreamIds?.has(streamId) ?? false) &&
    client.rooms.has(`live:${streamId}`)
  );
}
