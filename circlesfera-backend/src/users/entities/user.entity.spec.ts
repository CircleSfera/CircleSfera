import { instanceToPlain } from 'class-transformer';
import { describe, expect, it } from 'vitest';
import { UserEntity } from './user.entity.js';

// What the API reference (/api/docs) lists for an account, against what a
// response carries: a field left out of every response (@Exclude) is not
// listed either, so the reference neither promises it nor names it.
describe('UserEntity in the API reference', () => {
  const documented = (
    (Reflect.getMetadata(
      'swagger/apiModelPropertiesArray',
      UserEntity.prototype,
    ) as string[] | undefined) ?? []
  ).map((property) => property.replace(/^:/, ''));

  it('documents only what a response carries', () => {
    const account = Object.assign(
      new UserEntity({}),
      Object.fromEntries(documented.map((property) => [property, 'value'])),
    );
    const sent = Object.keys(instanceToPlain(account));

    expect(documented.length).toBeGreaterThan(0);
    expect(documented.filter((property) => !sent.includes(property))).toEqual(
      [],
    );
  });

  it("does not document the account's old passkey challenge slot", () => {
    expect(documented).not.toContain('currentChallenge');
  });
});
