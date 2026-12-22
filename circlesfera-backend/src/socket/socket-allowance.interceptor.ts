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

// How many realtime messages of any kind an account may send at once, and how
// many more each second after. The start of a call sends a few dozen in a
// moment; a person writing, reacting and reading sends far fewer.
export const SOCKET_BURST = 120;
export const SOCKET_MESSAGES_PER_SECOND = 20;

const SWEEP_EVERY_MS = 60_000;

interface Allowance {
  tokens: number;
  at: number;
  warned: boolean;
}

// Drops, without an answer, what an account sends past its allowance, before
// anything reads the message. It counts all its connections together, and
// never what anyone else sends.
@Injectable()
export class SocketAllowanceInterceptor implements NestInterceptor {
  private readonly logger = new Logger(SocketAllowanceInterceptor.name);
  private readonly allowances = new Map<string, Allowance>();
  private sweptAt = 0;

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const client = context.switchToWs().getClient<Socket>();
    const user = client.data?.user as SocketAuthUser | undefined;
    const key = user?.sub ?? client.id;
    return this.take(key, Date.now()) ? next.handle() : EMPTY;
  }

  private take(key: string, now: number): boolean {
    this.sweep(now);
    const allowance = this.allowances.get(key) ?? {
      tokens: SOCKET_BURST,
      at: now,
      warned: false,
    };
    this.allowances.set(key, allowance);
    allowance.tokens = this.tokensAt(allowance, now);
    allowance.at = now;
    if (allowance.tokens >= 1) {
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
