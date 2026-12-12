import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { describeFailure, ScriptError } from './script-failure.js';

describe('the failure a script prints', () => {
  it('never quotes the message of an error, which may hold the values of a row', () => {
    const prisma = new Prisma.PrismaClientKnownRequestError(
      'Invalid `prisma.companyVerification.updateMany()` invocation: taxId "B12345678"',
      { code: 'P2000', clientVersion: 'test' },
    );
    const plain = new Error('duplicate key: (taxId)=(ESX1234567X)');

    expect(describeFailure(prisma)).toBe('PrismaClientKnownRequestError P2000');
    expect(describeFailure(plain)).toBe('Error');
    expect(describeFailure(prisma)).not.toContain('B12345678');
    expect(describeFailure(plain)).not.toContain('ESX1234567X');
  });

  it('prints a database or network code, but not a code that is not one', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.2'), {
      code: 'ECONNREFUSED',
    });
    const odd = Object.assign(new Error('x'), { code: 'ES 1234567' });

    expect(describeFailure(refused)).toBe('Error ECONNREFUSED');
    expect(describeFailure(odd)).toBe('Error');
    expect(describeFailure('B12345678')).toBe('Error');
    expect(describeFailure(null)).toBe('Error');
  });

  it('prints the message of an error the script wrote itself', () => {
    expect(describeFailure(new ScriptError('DATABASE_URL must be set'))).toBe(
      'DATABASE_URL must be set',
    );
  });
});
