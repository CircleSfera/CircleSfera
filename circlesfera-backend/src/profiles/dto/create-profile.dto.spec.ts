import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateProfileDto } from './create-profile.dto.js';

const usernameErrors = async (username: string) =>
  (await validate(plainToInstance(CreateProfileDto, { username })))
    .filter((error) => error.property === 'username')
    .flatMap((error) => Object.keys(error.constraints ?? {}));

// The shape of a name only: a reserved one is refused by the service, with
// its own code.
describe('CreateProfileDto: username', () => {
  it.each(['ana', 'explorer.mike', 'apiary', 'p_1', 'an.a', '_ana_'])(
    'accepts %s',
    async (username) => {
      expect(await usernameErrors(username)).toEqual([]);
    },
  );

  // As Instagram: a new name does not start or end with a dot, nor hold two
  // dots in a row.
  it.each(['.ana', 'ana.', 'an..a', '...'])('refuses %s', async (username) => {
    expect(await usernameErrors(username)).toContain('matches');
  });
});
