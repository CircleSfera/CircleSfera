import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import { goneAs } from './gone-row.js';

describe('goneAs', () => {
  const gone = goneAs(ErrorCode.POST_NOT_FOUND, 'Post not found');

  it('says that a row somebody deleted first is not there', () => {
    expect(() =>
      gone(Object.assign(new Error('no row'), { code: 'P2025' })),
    ).toThrow(
      expect.objectContaining({ errorCode: 'POST_NOT_FOUND', status: 404 }),
    );
  });

  it.each([
    ['another failure of the database', { code: 'P2002' }],
    ['a failure with no code', new Error('db down')],
    ['nothing at all', null],
  ])('lets %s go on as it was', (_name, failure) => {
    let thrown: unknown = 'nothing thrown';
    try {
      gone(failure);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(failure);
  });
});
