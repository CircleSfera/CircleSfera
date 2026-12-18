import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateReportDto } from './create-report.dto.js';

const check = async (body: Record<string, unknown>) =>
  (
    await validate(
      plainToInstance(CreateReportDto, {
        targetType: 'POST',
        targetId: 'p-1',
        ...body,
      }),
    )
  ).map((e) => e.property);

describe('CreateReportDto: what its author can set', () => {
  it('has no field for the ticket a handover filed a report for', async () => {
    // With the application's whitelist, a body naming it is refused.
    expect(
      await validate(
        plainToInstance(CreateReportDto, {
          targetType: 'SYSTEM',
          targetId: 't-1',
          reason: 'OTHER',
          handoverTicketId: 't-1',
        }),
        { whitelist: true, forbidNonWhitelisted: true },
      ).then((errors) => errors.map((e) => e.property)),
    ).toEqual(['handoverTicketId']);
  });
});

describe('CreateReportDto: intellectual property', () => {
  it('asks who holds the right and the work concerned', async () => {
    expect(await check({ reason: 'INTELLECTUAL_PROPERTY' })).toEqual([
      'rightsHolder',
      'workConcerned',
    ]);
    expect(
      await check({
        reason: 'INTELLECTUAL_PROPERTY',
        rightsHolder: '   ',
        workConcerned: 'My photo',
      }),
    ).toEqual(['rightsHolder']);
    expect(
      await check({
        reason: 'INTELLECTUAL_PROPERTY',
        rightsHolder: 'Ana Ruiz',
        workConcerned: 'My photo',
      }),
    ).toEqual([]);
  });

  it('keeps each within its length', async () => {
    expect(
      await check({
        reason: 'INTELLECTUAL_PROPERTY',
        rightsHolder: 'a'.repeat(201),
        workConcerned: 'w'.repeat(501),
      }),
    ).toEqual(['rightsHolder', 'workConcerned']);
  });

  it('other reasons need neither', async () => {
    expect(await check({ reason: 'SELF_HARM' })).toEqual([]);
  });
});

describe('CreateReportDto: reasons', () => {
  it('takes nudity or sexual content as a reason of its own, with nothing more asked', async () => {
    expect(await check({ reason: 'SEXUAL_CONTENT' })).toEqual([]);
    expect(await check({ reason: 'NUDITY' })).toEqual(['reason']);
  });
});
