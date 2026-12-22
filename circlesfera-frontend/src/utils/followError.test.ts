import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { tellFollowError } from './followError';

vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn() } }));

const t = i18n.t.bind(i18n);

describe('tellFollowError', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [
      'the email is not verified',
      { status: 403, data: { message: 'EMAIL_NOT_VERIFIED' } },
      'errors.codes.EMAIL_NOT_VERIFIED',
    ],
    [
      'there is no connection',
      { isNetworkError: true },
      'errors.generic.network',
    ],
    ['of too many attempts', { status: 429 }, 'errors.generic.rate_limited'],
    ['of anything else', { status: 400 }, 'onboarding.follow_error'],
  ])('says it when %s', (_why, error, key) => {
    tellFollowError(error, t);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(t(key));
  });

  it('does not say a limit reached again: the API client says it, with when to try', () => {
    tellFollowError(
      { status: 429, data: { errorCode: 'ACTION_LIMIT_REACHED' } },
      t,
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});
