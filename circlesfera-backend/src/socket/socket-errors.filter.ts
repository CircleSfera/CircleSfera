import {
  type ArgumentsHost,
  Catch,
  HttpException,
  Logger,
} from '@nestjs/common';
import { BaseWsExceptionFilter, WsException } from '@nestjs/websockets';
import * as Sentry from '@sentry/nestjs';
import { redactSensitiveText } from '../common/utils/redaction.util.js';

// Lines of each kind written in a minute at most: a client decides how often
// its messages fail. The rest are counted and told in one line.
export const SOCKET_ERROR_LINES_PER_MINUTE = 60;
const MINUTE_MS = 60_000;

/** How many lines of one kind have been written in the current minute. */
class LineBudget {
  private from = 0;
  private lines = 0;
  private untold = 0;

  constructor(private readonly tellUntold: (count: number) => void) {}

  take(now: number): boolean {
    if (now - this.from >= MINUTE_MS) {
      const { untold } = this;
      this.from = now;
      // The line that tells of the untold ones is one more.
      this.lines = untold > 0 ? 1 : 0;
      this.untold = 0;
      if (untold > 0) this.tellUntold(untold);
    }
    if (this.lines >= SOCKET_ERROR_LINES_PER_MINUTE) {
      this.untold += 1;
      return false;
    }
    this.lines += 1;
    return true;
  }
}

// What went wrong with a realtime message. The framework answers the client
// and says nothing here, so a message refused every time would go unnoticed:
// each is logged with the name of its event, never with anything the client
// wrote.
@Catch()
export class SocketErrorsFilter extends BaseWsExceptionFilter {
  private readonly log = new Logger(SocketErrorsFilter.name);
  // Apart, so that messages written wrong on purpose cannot use up the lines
  // of the failures that are the server's own.
  private readonly refusals = new LineBudget((count) =>
    this.log.warn(`${count} more realtime messages refused, not told here`),
  );
  private readonly failures = new LineBudget((count) =>
    this.log.error(`${count} more realtime messages failed, not told here`),
  );

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof WsException) {
      super.catch(exception as never, host);
      return;
    }
    const event = host.switchToWs().getPattern();
    const refusal = refusalOf(exception);
    if (refusal !== null) {
      if (this.refusals.take(Date.now())) {
        this.log.warn(`Refused "${event}": ${refusal}`);
      }
    } else if (this.failures.take(Date.now())) {
      this.log.error(
        `"${event}" failed: ${redactSensitiveText(
          exception instanceof Error
            ? exception.stack || exception.message
            : String(exception),
        )}`,
      );
      Sentry.captureException(exception);
    }
    // Told as the framework tells it; given the error itself, it would log it
    // once more, whole.
    super.catch(new WsException('Internal server error') as never, host);
  }
}

// Why a message was refused, or null when it is the server that failed. One
// nested so deep that reading it runs out of stack is the client's doing.
function refusalOf(exception: unknown): string | null {
  if (exception instanceof HttpException) return reasonOf(exception);
  if (
    exception instanceof RangeError &&
    exception.message.includes('call stack')
  ) {
    return 'nested too deep';
  }
  return null;
}

// Which fields were wrong and why. The messages of the validation name the
// fields of the class and hold no value; a field the class does not have is
// named by the client, so it is only said that there was one.
function reasonOf(exception: HttpException): string {
  const answer = exception.getResponse();
  const message =
    typeof answer === 'object' && answer !== null && 'message' in answer
      ? answer.message
      : answer;
  const reasons = [message]
    .flat()
    .map((reason) =>
      /^property [\s\S]* should not exist$/.test(String(reason))
        ? 'a field it does not have'
        : String(reason),
    );
  return [...new Set(reasons)].join('; ').slice(0, 500);
}
