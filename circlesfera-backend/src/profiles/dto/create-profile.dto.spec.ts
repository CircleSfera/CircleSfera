import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateProfileDto } from './create-profile.dto.js';

const usernameErrors = async (username: string) =>
  (await validate(plainToInstance(CreateProfileDto, { username })))
    .filter((error) => error.property === 'username')
    .flatMap((error) => Object.keys(error.constraints ?? {}));

// A Profile's page is circlesfera.com/<username>: a new Profile may not take
// the name of an address of the site (RESERVED_USERNAMES).
describe('CreateProfileDto: username', () => {
  it.each(['explore', 'Explore', 'pricing', 'api', 'robots.txt'])(
    'refuses %s, an address of the site',
    async (username) => {
      expect(await usernameErrors(username)).toContain('notReservedUsername');
    },
  );

  it.each(['ana', 'explorer.mike', 'apiary', 'p_1'])(
    'accepts %s',
    async (username) => {
      expect(await usernameErrors(username)).toEqual([]);
    },
  );
});
