import {
  type ArgumentsHost,
  Catch,
  HttpException,
  Logger,
} from '@nestjs/common';
import { BaseWsExceptionFilter, WsException } from '@nestjs/websockets';
import * as Sentry from '@sentry/nestjs';
import { redactSensitiveText } from '../common/utils/redaction.util.js';

// What went wrong with a realtime message. The framework answers the client
// and says nothing here, so a message refused every time would go unnoticed:
// each is logged with the name of its event, never with what it carried.
@Catch()
export class SocketErrorsFilter extends BaseWsExceptionFilter {
  private readonly log = new Logger(SocketErrorsFilter.name);

  override catch(exception: unknown, host: ArgumentsHost): void {
    const event = host.switchToWs().getPattern();
    if (exception instanceof HttpException) {
      this.log.warn(`Refused "${event}": ${reasonOf(exception)}`);
    } else if (!(exception instanceof WsException)) {
      this.log.error(
        `"${event}" failed: ${redactSensitiveText(
          exception instanceof Error
            ? exception.stack || exception.message
            : String(exception),
        )}`,
      );
      Sentry.captureException(exception);
    }
    super.catch(exception as never, host);
  }
}

// Which fields were wrong and why: the messages of the validation name them
// and hold no value.
function reasonOf(exception: HttpException): string {
  const answer = exception.getResponse();
  const message =
    typeof answer === 'object' && answer !== null && 'message' in answer
      ? answer.message
      : answer;
  return Array.isArray(message) ? message.join('; ') : String(message);
}
