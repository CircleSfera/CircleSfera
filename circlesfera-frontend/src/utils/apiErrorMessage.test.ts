import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { createTestI18n } from '../test/test-utils';
import {
  apiErrorCode,
  apiErrorDetails,
  apiErrorMessage,
  isEmailNotVerified,
  isIdentityVerificationRequired,
} from './apiErrorMessage';

// The error the API client rejects with (see handleApiError).
const clientError = (
  status: number | undefined,
  data?: object,
  extra: object = {},
) =>
  Object.assign(new Error('server text, never shown'), {
    status,
    data,
    ...extra,
  });

describe('apiErrorMessage', () => {
  const i18n = createTestI18n('es');
  const t = i18n.t.bind(i18n);

  it('shows the error code text in the reader language', () => {
    const error = clientError(400, { errorCode: 'PLAN_NOT_FOUND' });
    expect(apiErrorMessage(error, t, 'feedPrefs.error')).toBe(
      es.errors.codes.PLAN_NOT_FOUND,
    );
  });

  it('says the last day to withdraw, written for the reader language', () => {
    const error = clientError(400, {
      errorCode: 'WITHDRAWAL_PERIOD_ENDED',
      details: { deadline: '2026-11-15T12:00:00.000Z' },
    });
    expect(apiErrorMessage(error, t)).toBe(
      'Los 14 días para desistir de este plan terminaron el 15 de noviembre de 2026. Aún puedes cancelarlo al final de su periodo.',
    );

    const english = createTestI18n('en');
    expect(apiErrorMessage(error, english.t.bind(english))).toBe(
      'The 14 days to withdraw from this plan ended on November 15, 2026. You can still cancel it at the end of its period.',
    );
  });

  it('puts the values the error carries into its text', () => {
    const error = clientError(403, {
      errorCode: 'PAYER_UNDER_AGE',
      details: { minAge: 18, nested: { no: 1 } },
    });
    expect(apiErrorMessage(error, t)).toBe(
      'Puedes pagar a partir de los 18 años, según la fecha de nacimiento de tu cuenta.',
    );
  });

  it('reads the raw Axios shape too', () => {
    const error = {
      response: { status: 403, data: { errorCode: 'EMAIL_NOT_VERIFIED' } },
    };
    expect(apiErrorMessage(error, t)).toBe(es.errors.codes.EMAIL_NOT_VERIFIED);
  });

  it('falls back by kind of failure, then to the screen message', () => {
    expect(
      apiErrorMessage(
        clientError(undefined, undefined, { isNetworkError: true }),
        t,
      ),
    ).toBe(es.errors.generic.network);
    expect(apiErrorMessage(clientError(429, {}), t)).toBe(
      es.errors.generic.rate_limited,
    );
    expect(apiErrorMessage(clientError(401, {}), t)).toBe(
      es.errors.generic.session_expired,
    );
    expect(apiErrorMessage(clientError(503, {}), t)).toBe(
      es.errors.generic.server,
    );
    expect(
      apiErrorMessage(
        clientError(400, { errorCode: 'HTTP_EXCEPTION' }),
        t,
        'feedPrefs.error',
      ),
    ).toBe(t('feedPrefs.error'));
    expect(apiErrorMessage(clientError(400, {}), t)).toBe(
      es.errors.generic.unknown,
    );
  });

  it('on sign-in forms a 401 is wrong credentials, not an ended session', () => {
    expect(
      apiErrorMessage(clientError(401, {}), t, 'auth.login.default_error', {
        signIn: true,
      }),
    ).toBe(t('auth.login.default_error'));
  });

  it('on sign-in forms the generic UNAUTHORIZED code is also wrong credentials', () => {
    const refused = clientError(401, { errorCode: 'UNAUTHORIZED' });
    expect(
      apiErrorMessage(refused, t, 'auth.login.default_error', { signIn: true }),
    ).toBe(t('auth.login.default_error'));
    // Elsewhere the same code keeps its own text.
    expect(apiErrorMessage(refused, t, 'feedPrefs.error')).toBe(
      t('errors.codes.UNAUTHORIZED'),
    );
  });

  it('never shows the server text', () => {
    const error = clientError(400, { message: 'Username is available' });
    expect(apiErrorMessage(error, t, 'feedPrefs.error')).not.toContain(
      'Username',
    );
  });

  it('reads the code and the details of either shape', () => {
    expect(
      apiErrorCode(clientError(403, { errorCode: 'ACCOUNT_BANNED' })),
    ).toBe('ACCOUNT_BANNED');
    expect(
      apiErrorDetails({
        response: { data: { details: { appealToken: 'x' } } },
      }),
    ).toEqual({ appealToken: 'x' });
    expect(apiErrorCode(null)).toBeUndefined();
  });

  it('recognises a purchase refused until the identity is verified', () => {
    const refusal = 'Debes verificar tu identidad primero para poder comprar.';
    expect(
      isIdentityVerificationRequired(
        Object.assign(new Error(refusal), { status: 403, data: {} }),
      ),
    ).toBe(true);
    expect(
      isIdentityVerificationRequired({
        response: { status: 403, data: { message: [refusal] } },
      }),
    ).toBe(true);
    expect(
      isIdentityVerificationRequired({
        response: { status: 403, data: { message: refusal } },
      }),
    ).toBe(true);
    // The code the server sends now, whatever the sentence says.
    expect(
      isIdentityVerificationRequired(
        clientError(403, {
          errorCode: 'IDENTITY_VERIFICATION_REQUIRED',
          message: 'Verify your identity first.',
        }),
      ),
    ).toBe(true);
    // The age of whoever pays has to be shown: the same way out.
    expect(
      isIdentityVerificationRequired(
        clientError(403, { errorCode: 'PAYER_AGE_PROOF_REQUIRED' }),
      ),
    ).toBe(true);
    // Another refusal, another status, or nothing to read.
    expect(
      isIdentityVerificationRequired(
        Object.assign(new Error('Forbidden'), { status: 403, data: {} }),
      ),
    ).toBe(false);
    expect(
      isIdentityVerificationRequired(
        Object.assign(new Error(refusal), { status: 400, data: {} }),
      ),
    ).toBe(false);
    expect(isIdentityVerificationRequired({ status: 403 })).toBe(false);
    expect(isIdentityVerificationRequired(null)).toBe(false);
  });

  it('recognises a refusal for an email not verified yet', () => {
    // The guard answers a 403 whose message is the code.
    expect(
      isEmailNotVerified(
        clientError(403, {
          message: 'EMAIL_NOT_VERIFIED',
          errorCode: 'HTTP_EXCEPTION',
        }),
      ),
    ).toBe(true);
    expect(
      isEmailNotVerified(clientError(403, { errorCode: 'EMAIL_NOT_VERIFIED' })),
    ).toBe(true);
    expect(
      isEmailNotVerified(clientError(400, { message: 'EMAIL_NOT_VERIFIED' })),
    ).toBe(false);
    expect(isEmailNotVerified(clientError(403, { message: 'Forbidden' }))).toBe(
      false,
    );
    expect(isEmailNotVerified(null)).toBe(false);
  });

  it('says every refusal of the Ads Manager in both languages', () => {
    const codes = Object.values(ErrorCode).filter((code) =>
      /^ADS?_/.test(code),
    );
    expect(codes).toContain('ADS_NOT_OPEN');
    for (const code of codes) {
      expect(es.errors.codes, code).toHaveProperty(code);
      expect(en.errors.codes, code).toHaveProperty(code);
    }
    expect(
      apiErrorMessage(
        clientError(400, {
          errorCode: 'AD_SET_BUDGET_INVALID',
          details: {
            minCents: 1000,
            maxCents: 1000000,
            minEuros: 10,
            maxEuros: 10000,
          },
        }),
        t,
      ),
    ).toBe(
      'Este presupuesto debe estar entre 10 y 10000 euros, IVA no incluido.',
    );
  });

  it('both languages translate every error code and generic message', () => {
    // Those the screen that meets them says in its own words.
    const said = [
      'PROFILE_PINS_FULL',
      'FAVORITES_FULL',
      'FAVORITE_NOT_FOLLOWED',
    ];
    expect(Object.keys(es.errors.codes)).toEqual(
      expect.arrayContaining(
        Object.values(ErrorCode).filter((code) => !said.includes(code)),
      ),
    );
    expect(Object.keys(es.errors.codes).sort()).toEqual(
      Object.keys(en.errors.codes).sort(),
    );
    expect(Object.keys(es.errors.generic).sort()).toEqual(
      Object.keys(en.errors.generic).sort(),
    );
  });
});
