import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { UpdateSettingsDto } from './update-settings.dto.js';

const errorsFor = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateSettingsDto, body))).map(
    (e) => e.property,
  );

// Every other field is a column that cannot be empty: null used to pass
// @IsOptional() and reach the database, which answered 500. It is refused
// (the validation pipe answers 400); left out, nothing is checked.
describe('UpdateSettingsDto: fields that cannot be emptied', () => {
  const fields: [string, unknown][] = [
    ['privacyLevel', 'PRIVATE'],
    ['contentPreference', 'MATURE'],
    ['blurSensitiveContent', false],
    ['emailNotifications', false],
    ['pushNotifications', false],
    ['pushLikes', false],
    ['pushComments', false],
    ['pushFollows', false],
    ['pushMessages', false],
    ['pushLive', false],
    ['saveStoriesToArchive', false],
    ['allowStoryShares', false],
    ['postsInSearchEngines', false],
    ['mentionsFrom', 'FOLLOWING'],
    ['tagsFrom', 'NOBODY'],
    ['manualTagApproval', true],
    ['messageRequests', false],
    ['newsletter', false],
    ['isOnboarded', true],
  ];

  it.each(fields)('refuses %s: null', async (field) => {
    expect(await errorsFor({ [field]: null })).toEqual([field]);
  });

  it.each(fields)('takes %s: %s', async (field, value) => {
    expect(await errorsFor({ [field]: value })).toEqual([]);
  });

  it('checks nothing that is left out', async () => {
    expect(await errorsFor({})).toEqual([]);
  });
});

describe('UpdateSettingsDto: country', () => {
  it('takes a country of the closed list, whatever its case', async () => {
    expect(await errorsFor({ country: 'es' })).toEqual([]);
    expect(plainToInstance(UpdateSettingsDto, { country: 'es' }).country).toBe(
      'ES',
    );
  });

  it('takes null, which goes back to the country of the network', async () => {
    expect(await errorsFor({ country: null })).toEqual([]);
  });

  it.each(['Spain', 'XY', 'ESP', ''])('refuses %s', async (country) => {
    expect(await errorsFor({ country })).toEqual(['country']);
  });
});
