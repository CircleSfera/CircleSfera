import type { Socket } from 'socket.io';

// The connections whose account is still being worked out. An app writes as
// soon as it connects, which may be before the server knows who it is.
const arriving = new WeakMap<Socket, Promise<void>>();

/**
 * Says that a connection has just arrived. Its messages wait until the
 * function returned is called, whether its account was found or not.
 */
export function arrive(client: Socket): () => void {
  let ready!: () => void;
  arriving.set(
    client,
    new Promise<void>((done) => {
      ready = done;
    }),
  );
  return () => {
    arriving.delete(client);
    ready();
  };
}

/** What to wait for before reading a message, if there is anything. */
export function arrival(client: Socket): Promise<void> | undefined {
  return arriving.get(client);
}
