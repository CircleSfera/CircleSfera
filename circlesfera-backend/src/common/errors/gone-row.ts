import type { ErrorCode } from '@circlesfera/shared';
import { AppException } from './app.exception.js';

/**
 * For the `catch` of a write on one row: when somebody deleted the row
 * first, the answer is that it is not there, not a server error. Any other
 * failure goes on as it was.
 */
export function goneAs(errorCode: ErrorCode, message: string) {
  return (error: unknown): never => {
    if ((error as { code?: string } | null)?.code === 'P2025') {
      throw AppException.NotFound(errorCode, message);
    }
    throw error;
  };
}
