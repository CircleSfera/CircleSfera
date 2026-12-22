import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { EMPTY, type Observable } from 'rxjs';
import type { Socket } from 'socket.io';
import type { SocketAuthUser } from './services/socket-auth.service.js';
import { arrival } from './socket-ready.js';

// How many realtime messages of any kind an account may send at once, and how
// many more each second after. The start of a call sends a few dozen in a
// moment; a person writing, reacting and reading sends far fewer.
export const SOCKET_BURST = 120;
export const SOCKET_MESSAGES_PER_SECOND = 20;

// The messages that end something, and how many more of them get through once
// the rest is spent: without them two people stay busy in a call that is
// over, or someone who left a live is still counted in it.
const ENDINGS = new Set(['call:hangup', 'call:decline', 'live:leave']);
export const SOCKET_ENDINGS_KEPT = 10;

const SWEEP_EVERY_MS = 60_000;

interface Allowance {
  tokens: number;
  at: number;
  warned: boolean;
}

// Holds the messages of a connection until its account is known, and drops,
// without an answer, what an account sends past its allowance, before
// anything reads the message. It counts all its connections together, and
// never what anyone else sends.
@Injectable()
export class SocketAllowanceInterceptor implements NestInterceptor {
  private readonly logger = new Logger(SocketAllowanceInterceptor.name);
  private readonly allowances = new Map<string, Allowance>();
  private sweptAt = 0;

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const message = context.switchToWs();
    const client = message.getClient<Socket>();
    const ending = ENDINGS.has(message.getPattern());

    const arriving = arrival(client);
    if (arriving) {
      // Counted for the connection alone meanwhile, so that no one can have
      // the server hold messages without end.
      if (!this.take(client.id, ending)) return EMPTY;
      await arriving;
    }

    const user = client.data?.user as SocketAuthUser | undefined;
    if (!user) return EMPTY;
    return this.take(user.sub, ending) ? next.handle() : EMPTY;
  }

  private take(key: string, ending: boolean): boolean {
    const now = Date.now();
    this.sweep(now);
    const allowance = this.allowances.get(key) ?? {
      tokens: SOCKET_BURST,
      at: now,
      warned: false,
    };
    this.allowances.set(key, allowance);
    allowance.tokens = this.tokensAt(allowance, now);
    allowance.at = now;
    if (allowance.tokens >= (ending ? 1 - SOCKET_ENDINGS_KEPT : 1)) {
      allowance.tokens -= 1;
      return true;
    }
    if (!allowance.warned) {
      allowance.warned = true;
      this.logger.warn(
        `Account ${key} sends realtime messages too fast; the excess is dropped`,
      );
    }
    return false;
  }

  private tokensAt(allowance: Allowance, now: number): number {
    return Math.min(
      SOCKET_BURST,
      allowance.tokens +
        ((now - allowance.at) / 1000) * SOCKET_MESSAGES_PER_SECOND,
    );
  }

  // Forgets whoever has their whole allowance back: a new one is the same.
  private sweep(now: number): void {
    if (now - this.sweptAt < SWEEP_EVERY_MS) return;
    this.sweptAt = now;
    for (const [key, allowance] of this.allowances) {
      if (this.tokensAt(allowance, now) >= SOCKET_BURST) {
        this.allowances.delete(key);
      }
    }
  }
}
