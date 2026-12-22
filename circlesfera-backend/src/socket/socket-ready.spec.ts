import type { Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { arrival, arrive, SOCKET_ARRIVAL_MS } from './socket-ready.js';

describe('a connection that has just arrived', () => {
  const connection = () =>
    ({ disconnect: vi.fn() }) as unknown as Socket & {
      disconnect: ReturnType<typeof vi.fn>;
    };
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is waited for until it is ready, and then not closed', async () => {
    const client = connection();
    const ready = arrive(client);
    const waiting = arrival(client);

    ready();
    await expect(waiting).resolves.toBeUndefined();
    expect(arrival(client)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(SOCKET_ARRIVAL_MS * 2);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('is closed when it takes too long, and nothing goes on waiting for it', async () => {
    const client = connection();
    const ready = arrive(client);
    const waiting = arrival(client);

    await vi.advanceTimersByTimeAsync(SOCKET_ARRIVAL_MS);
    expect(client.disconnect).toHaveBeenCalledExactlyOnceWith(true);
    await expect(waiting).resolves.toBeUndefined();
    // Its session may still be answered for later: it changes nothing.
    expect(ready).not.toThrow();
  });
});
