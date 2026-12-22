import type { Socket } from 'socket.io';

// How long a connection may take to be recognised. Its messages are held
// meanwhile, so it cannot be left waiting without end.
export const SOCKET_ARRIVAL_MS = 10_000;

// The connections whose account is still being worked out. An app writes as
// soon as it connects, which may be before the server knows who it is.
const arriving = new WeakMap<Socket, Promise<void>>();

/**
 * Says that a connection has just arrived. Its messages wait until the
 * function returned is called, whether its account was found or not; one
 * that takes too long is closed.
 */
export function arrive(client: Socket): () => void {
  let release!: () => void;
  arriving.set(
    client,
    new Promise<void>((done) => {
      release = done;
    }),
  );
  const ready = () => {
    clearTimeout(tooLong);
    arriving.delete(client);
    release();
  };
  const tooLong = setTimeout(() => {
    client.disconnect(true);
    // What it had sent is let go of too: with no account, nothing is done.
    ready();
  }, SOCKET_ARRIVAL_MS);
  tooLong.unref();
  return ready;
}

/** What to wait for before reading a message, if there is anything. */
export function arrival(client: Socket): Promise<void> | undefined {
  return arriving.get(client);
}
