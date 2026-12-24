import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { JoinWaitlistDto } from './join-waitlist.dto.js';

const wrong = async (body: object) =>
  (await validate(plainToInstance(JoinWaitlistDto, body))).map(
    ({ property }) => property,
  );

describe('JoinWaitlistDto', () => {
  const email = 'ana@example.com';

  it('takes an email with the language of the app, or without it', async () => {
    expect(await wrong({ email, locale: 'es' })).toEqual([]);
    expect(await wrong({ email })).toEqual([]);
  });

  it.each([null, '', 'xx'])('refuses %j as a language', async (locale) => {
    expect(await wrong({ email, locale })).toEqual(['locale']);
  });
});
