import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

// The limit of requests, by address. Realtime messages are not requests: they
// carry no address, so all of them would count as one person's and anyone
// could use up everyone's. They have an allowance of their own, for each
// account (SocketAllowanceInterceptor).
@Injectable()
export class RequestThrottlerGuard extends ThrottlerGuard {
  protected override async shouldSkip(
    context: ExecutionContext,
  ): Promise<boolean> {
    return context.getType() === 'ws';
  }
}
