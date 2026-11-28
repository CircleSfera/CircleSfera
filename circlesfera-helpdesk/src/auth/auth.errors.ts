import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * What the sign-in answers when it refuses. One answer per kind of refusal,
 * the same whatever the reason inside it: a wrong password, an unknown email,
 * an unknown organization and a disabled or locked agent all read
 * `invalid_credentials`, so an answer never tells whether an account exists.
 */
export const AuthErrorCode = {
  INVALID_REQUEST: 'invalid_request',
  INVALID_CREDENTIALS: 'invalid_credentials',
  INVALID_CHALLENGE: 'invalid_challenge',
  INVALID_CODE: 'invalid_code',
  INVALID_INVITATION: 'invalid_invitation',
  PASSWORD_NOT_ACCEPTED: 'password_not_accepted',
  NOT_SIGNED_IN: 'not_signed_in',
  REQUEST_REFUSED: 'request_refused',
} as const;

export type AuthErrorCode = (typeof AuthErrorCode)[keyof typeof AuthErrorCode];

const MESSAGES: Record<AuthErrorCode, string> = {
  invalid_request: 'The request is missing a field or has one malformed.',
  invalid_credentials: 'The organization, email or password is not right.',
  invalid_challenge: 'This sign-in has ended. Start again.',
  invalid_code: 'The code is not right.',
  invalid_invitation: 'This invitation cannot be used.',
  password_not_accepted: 'A password has between 12 and 128 characters.',
  not_signed_in: 'Sign in to continue.',
  request_refused: 'This request is refused.',
};

const STATUS: Record<AuthErrorCode, HttpStatus> = {
  invalid_request: HttpStatus.BAD_REQUEST,
  invalid_credentials: HttpStatus.UNAUTHORIZED,
  invalid_challenge: HttpStatus.UNAUTHORIZED,
  invalid_code: HttpStatus.UNAUTHORIZED,
  invalid_invitation: HttpStatus.UNAUTHORIZED,
  password_not_accepted: HttpStatus.BAD_REQUEST,
  not_signed_in: HttpStatus.UNAUTHORIZED,
  request_refused: HttpStatus.FORBIDDEN,
};

export function authError(code: AuthErrorCode): HttpException {
  const statusCode = STATUS[code];
  return new HttpException(
    { statusCode, code, message: MESSAGES[code] },
    statusCode,
  );
}
