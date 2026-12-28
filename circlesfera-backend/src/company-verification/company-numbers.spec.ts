import { describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  holdsPersonalId,
  isSealed,
  maskNumber,
  numbersForStaff,
  openNumbers,
  sealNumbers,
  sealStoredNumbers,
} from './company-numbers.js';

const crypto = new CryptoService({
  get: (key: string) => (key === 'ENCRYPTION_KEY' ? 'k'.repeat(40) : undefined),
} as never);

describe('company numbers at rest', () => {
  it('are stored encrypted, each time differently, and read back as given', () => {
    const sealed = sealNumbers(crypto, {
      country: 'SE',
      taxId: '750102001801',
      registrationNumber: null,
    });
    expect(sealed.country).toBe('SE');
    expect(sealed.registrationNumber).toBeNull();
    expect(sealed.taxId).not.toContain('750102001801');
    expect(isSealed(sealed.taxId as string)).toBe(true);
    expect(sealNumbers(crypto, { taxId: '750102001801' }).taxId).not.toBe(
      sealed.taxId,
    );
    expect(openNumbers(crypto, sealed)).toEqual({
      country: 'SE',
      taxId: '750102001801',
      registrationNumber: null,
    });

    const abroad = sealNumbers(crypto, {
      taxId: null,
      registrationNumber: '2015/123456/07',
    });
    expect(abroad.registrationNumber).not.toContain('123456');
    expect(openNumbers(crypto, abroad).registrationNumber).toBe(
      '2015/123456/07',
    );
  });

  it('a number stored before they were encrypted is read as it is', () => {
    expect(
      openNumbers(crypto, {
        taxId: 'B12345674',
        registrationNumber: 'SC123456',
      }),
    ).toEqual({ taxId: 'B12345674', registrationNumber: 'SC123456' });
    expect(isSealed('B12345674')).toBe(false);
    expect(isSealed('2015/123456/07')).toBe(false);
  });

  it('a sole trader’s VAT number, in every country, is shown to staff with its last 4 characters only', () => {
    const staff = (kind: string, country: string | null, taxId: string) =>
      numbersForStaff(crypto, {
        kind,
        country,
        ...sealNumbers(crypto, { taxId, registrationNumber: null }),
      });
    // Spain's NIF is the DNI with its letter, Ireland's usually the PPS
    // number, Sweden's the personnummer: every one names a person.
    for (const [country, taxId, masked] of [
      ['ES', '12345678Z', '••••678Z'],
      ['IE', '1234567TA', '••••67TA'],
      ['SE', '750102001801', '••••1801'],
      ['IT', '12345678901', '••••8901'],
      ['DE', '123456789', '••••6789'],
      // Before the country was asked, Spanish.
      [null, '12345678Z', '••••678Z'],
    ] as const) {
      expect(staff('SOLE_TRADER', country, taxId)).toMatchObject({
        taxId: masked,
        taxIdMasked: true,
      });
      // A company's is not a person's.
      expect(staff('COMPANY', country, taxId)).toMatchObject({
        taxId,
        taxIdMasked: false,
      });
    }
    expect(holdsPersonalId({ kind: 'SOLE_TRADER' })).toBe(true);
    expect(holdsPersonalId({ kind: 'COMPANY' })).toBe(false);
    expect(maskNumber('750102001801')).toBe('••••1801');
  });

  it('a sole trader’s tax or registration number outside the EU is shown to staff with its last 4 characters only', () => {
    const staff = (kind: string, country: string, registrationNumber: string) =>
      numbersForStaff(crypto, {
        kind,
        country,
        ...sealNumbers(crypto, { taxId: null, registrationNumber }),
      });
    // An Indian PAN and a US Social Security number run together name a
    // person, and cannot be told from a business number by their shape.
    for (const [country, number, masked] of [
      ['IN', 'ABCPE1234F', '••••234F'],
      ['US', '123456789', '••••6789'],
      ['GB', 'SC123456', '••••3456'],
    ] as const) {
      expect(staff('SOLE_TRADER', country, number)).toEqual({
        kind: 'SOLE_TRADER',
        country,
        taxId: null,
        registrationNumber: masked,
        taxIdMasked: false,
        registrationNumberMasked: true,
      });
      // A company's is not a person's.
      expect(staff('COMPANY', country, number)).toMatchObject({
        registrationNumber: number,
        registrationNumberMasked: false,
      });
    }
  });

  it('a sole trader with no number has nothing masked', () => {
    expect(
      numbersForStaff(crypto, {
        kind: 'SOLE_TRADER',
        country: 'US',
        taxId: null,
        registrationNumber: null,
      }),
    ).toEqual({
      kind: 'SOLE_TRADER',
      country: 'US',
      taxId: null,
      registrationNumber: null,
      taxIdMasked: false,
      registrationNumberMasked: false,
    });
  });
});

describe('maskNumber', () => {
  it.each([
    ['12345678Z', '••••678Z'],
    ['12345678', '••••5678'],
    ['1234567', '••••7'],
    ['A12', '••••'],
    ['12', '••••'],
  ])('never tells a short number whole: %s', (number, shown) => {
    expect(maskNumber(number)).toBe(shown);
  });
});

describe('sealStoredNumbers', () => {
  const store = (
    rows: {
      id: string;
      taxId: string | null;
      registrationNumber: string | null;
    }[],
  ) => {
    // As Prisma pages: after an id, or from a cursor row, which gives
    // nothing once that row is gone.
    const prisma = {
      companyVerification: {
        findMany: vi.fn(
          ({
            where,
            cursor,
            take,
          }: {
            where: { id?: { gt: string } };
            cursor?: { id: string };
            take: number;
          }) => {
            let from = 0;
            if (cursor) {
              const at = rows.findIndex((row) => row.id === cursor.id);
              if (at < 0) return Promise.resolve([]);
              from = at + 1;
            }
            const after = where.id?.gt;
            return Promise.resolve(
              rows
                .slice(from)
                .filter((row) => after === undefined || row.id > after)
                .slice(0, take),
            );
          },
        ),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    return prisma;
  };
  const already = sealNumbers(crypto, { taxId: 'B12345674' }).taxId as string;
  const rows = [
    { id: 'a', taxId: 'B12345674', registrationNumber: null },
    { id: 'b', taxId: already, registrationNumber: null },
    { id: 'c', taxId: null, registrationNumber: 'SC123456' },
  ];

  it('encrypts only what is not, in batches, as it was given', async () => {
    const prisma = store(rows);
    await expect(
      sealStoredNumbers(prisma as never, crypto, { batch: 2 }),
    ).resolves.toEqual({ scanned: 3, sealed: 2 });
    expect(prisma.companyVerification.findMany).toHaveBeenCalledTimes(3);
    const updates = prisma.companyVerification.updateMany.mock.calls.map(
      ([args]) => args,
    );
    expect(updates.map((u) => u.where)).toEqual([rows[0], rows[2]]);
    const [first, second] = updates.map((u) => u.data);
    expect(isSealed(first.taxId)).toBe(true);
    expect(openNumbers(crypto, first)).toEqual({
      taxId: 'B12345674',
      registrationNumber: null,
    });
    expect(second.taxId).toBeNull();
    expect(openNumbers(crypto, second).registrationNumber).toBe('SC123456');
  });

  it('goes on to the end when the last row of a batch is deleted before the next', async () => {
    const live = [
      ...rows,
      { id: 'd', taxId: 'A87654321', registrationNumber: null },
      { id: 'e', taxId: 'B11111111', registrationNumber: null },
    ];
    const prisma = store(live);
    const page = prisma.companyVerification.findMany.getMockImplementation();
    prisma.companyVerification.findMany.mockImplementationOnce(async (args) => {
      const first = await page?.(args);
      // Row b, the last of the first batch, is deleted meanwhile.
      live.splice(
        live.findIndex((row) => row.id === 'b'),
        1,
      );
      return first ?? [];
    });
    await expect(
      sealStoredNumbers(prisma as never, crypto, { batch: 2 }),
    ).resolves.toEqual({ scanned: 5, sealed: 4 });
    expect(
      prisma.companyVerification.updateMany.mock.calls.map(
        ([args]) => args.where.id,
      ),
    ).toEqual(['a', 'c', 'd', 'e']);
  });

  it('writes nothing on a dry run, and leaves a row changed meanwhile for the next run', async () => {
    const dry = store(rows);
    await expect(
      sealStoredNumbers(dry as never, crypto, { dryRun: true }),
    ).resolves.toEqual({ scanned: 3, sealed: 2 });
    expect(dry.companyVerification.updateMany).not.toHaveBeenCalled();

    const busy = store(rows);
    busy.companyVerification.updateMany.mockResolvedValue({ count: 0 });
    await expect(sealStoredNumbers(busy as never, crypto)).resolves.toEqual({
      scanned: 3,
      sealed: 0,
    });
  });
});
