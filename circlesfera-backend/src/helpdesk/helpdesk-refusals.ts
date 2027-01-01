import { ErrorCode } from '@circlesfera/shared';
import { AppException } from '../common/errors/app.exception.js';

// What the Help Desk answers when a ticket cannot be read or changed.
export const ticketNotFound = () =>
  AppException.NotFound(ErrorCode.TICKET_NOT_FOUND, 'Support ticket not found');
export const messageEmpty = () =>
  AppException.BadRequest(
    ErrorCode.TICKET_MESSAGE_EMPTY,
    'The message is empty',
  );
export const withModeration = () =>
  AppException.Conflict(
    ErrorCode.TICKET_WITH_MODERATION,
    'This ticket is with moderation until its report is decided',
  );
export const notOpen = () =>
  AppException.Conflict(
    ErrorCode.TICKET_NOT_OPEN,
    'Only an open ticket can be handed over',
  );
