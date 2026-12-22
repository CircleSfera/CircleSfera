import {
  type ArgumentsHost,
  Catch,
  HttpException,
  Logger,
} from '@nestjs/common';
import { BaseWsExceptionFilter, WsException } from '@nestjs/websockets';
import * as Sentry from '@sentry/nestjs';
import { redactSensitiveText } from '../common/utils/redaction.util.js';

// Lines written in a minute at most: a client decides how often its messages
// fail. The rest are counted and told in one line.
export const SOCKET_ERROR_LINES_PER_MINUTE = 60;
const MINUTE_MS = 60_000;

// What went wrong with a realtime message. The framework answers the client
// and says nothing here, so a message refused every time would go unnoticed:
// each is logged with the name of its event, never with anything the client
// wrote.
@Catch()
export class SocketErrorsFilter extends BaseWsExceptionFilter {
  private readonly log = new Logger(SocketErrorsFilter.name);
  private minute = { from: 0, lines: 0, untold: 0 };

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof WsException) {
      super.catch(exception as never, host);
      return;
    }
    if (this.mayWrite(Date.now())) {
      const event = host.switchToWs().getPattern();
      if (exception instanceof HttpException) {
        this.log.warn(`Refused "${event}": ${reasonOf(exception)}`);
      } else {
        this.log.error(
          `"${event}" failed: ${redactSensitiveText(
            exception instanceof Error
              ? exception.stack || exception.message
              : String(exception),
          )}`,
        );
        Sentry.captureException(exception);
      }
    }
    // Told as the framework tells it; given the error itself, it would log it
    // once more, whole.
    super.catch(new WsException('Internal server error') as never, host);
  }

  private mayWrite(now: number): boolean {
    if (now - this.minute.from >= MINUTE_MS) {
      const { untold } = this.minute;
      this.minute = { from: now, lines: 0, untold: 0 };
      if (untold > 0) {
        this.log.warn(`${untold} more realtime messages failed, not told here`);
      }
    }
    if (this.minute.lines >= SOCKET_ERROR_LINES_PER_MINUTE) {
      this.minute.untold += 1;
      return false;
    }
    this.minute.lines += 1;
    return true;
  }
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
