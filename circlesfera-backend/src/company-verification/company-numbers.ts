import type { PrismaClient } from '@prisma/client';
import type { CryptoService } from '../common/services/crypto.service.js';

type Seal = Pick<CryptoService, 'encrypt'>;
type Open = Pick<CryptoService, 'decrypt'>;

type Numbers = {
  taxId?: string | null;
  registrationNumber?: string | null;
};

const MASK = '••••';

// The VAT, tax or registration number of a company is stored encrypted, in
// every country, with the key and service that keep the documents. Only the
// application uses them: no query
// looks a company up by its number.
export function sealNumbers<T extends Numbers>(crypto: Seal, row: T): T {
  return {
    ...row,
    ...(row.taxId != null && { taxId: crypto.encrypt(row.taxId) }),
    ...(row.registrationNumber != null && {
      registrationNumber: crypto.encrypt(row.registrationNumber),
    }),
  };
}

// A value sealed by CryptoService: hex IV, hex tag and hex text, with colons.
const SEALED = /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]*$/;

export function isSealed(value: string): boolean {
  return SEALED.test(value);
}

// Encrypts the numbers stored before they were, once, so that none stays
// readable at rest (src/scripts/encrypt-company-numbers.ts). A row changed
// meanwhile is left for the next run; one already sealed is not touched.
// Each batch starts after the last id seen, not from a cursor row: a row
// deleted between batches would end the run early.
export async function sealStoredNumbers(
  prisma: Pick<PrismaClient, 'companyVerification'>,
  crypto: Seal,
  { dryRun = false, batch = 200 } = {},
) {
  let lastId: string | undefined;
  let scanned = 0;
  let sealed = 0;
  for (;;) {
    const rows = await prisma.companyVerification.findMany({
      where: {
        ...(lastId && { id: { gt: lastId } }),
        OR: [{ taxId: { not: null } }, { registrationNumber: { not: null } }],
      },
      select: { id: true, taxId: true, registrationNumber: true },
      orderBy: { id: 'asc' },
      take: batch,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      scanned++;
      lastId = row.id;
      const plain = (value: string | null) => !!value && !isSealed(value);
      if (!plain(row.taxId) && !plain(row.registrationNumber)) continue;
      const seal = (value: string | null) =>
        plain(value) ? crypto.encrypt(value as string) : value;
      if (!dryRun) {
        const { count } = await prisma.companyVerification.updateMany({
          where: row,
          data: {
            taxId: seal(row.taxId),
            registrationNumber: seal(row.registrationNumber),
          },
        });
        if (count === 0) continue;
      }
      sealed++;
    }
  }
  return { scanned, sealed };
}

// The numbers as they were given. A number stored before they were
// encrypted is read as it is: a number is upper case letters, digits and
// slashes, never the colons of a sealed value, so the two cannot be taken
// for one another.
export function openNumbers<T extends Numbers>(crypto: Open, row: T): T {
  return {
    ...row,
    ...(row.taxId != null && { taxId: crypto.decrypt(row.taxId) }),
    ...(row.registrationNumber != null && {
      registrationNumber: crypto.decrypt(row.registrationNumber),
    }),
  };
}

// Whether the numbers of an application identify a person: a sole
// trader's, in every country, whichever is stored. A sole trader's tax
// number is the person's, and in many states it is their identity number
// itself (Spain's NIF is the DNI with its letter, Ireland's usually the PPS
// number, Sweden's the personnummer, India's PAN, a US Social Security
// number run together), so no list of states is kept. A company's never is.
export function holdsPersonalId(application: { kind: string }): boolean {
  return application.kind === 'SOLE_TRADER';
}

// Only the last 4 characters, and fewer of a short number, which they would
// tell whole or nearly.
export function maskNumber(value: string): string {
  const shown = value.length >= 8 ? 4 : Math.floor(value.length / 4);
  return `${MASK}${value.slice(value.length - shown)}`;
}

// What staff see of the numbers: in full, except a sole trader's (the VAT
// number in the EU, the tax or registration number elsewhere), which shows
// its last 4 characters until a member of staff asks for it (recorded).
export function numbersForStaff<T extends Numbers & { kind: string }>(
  crypto: Open,
  row: T,
): T & { taxIdMasked: boolean; registrationNumberMasked: boolean } {
  const open = openNumbers(crypto, row);
  const personal = holdsPersonalId(row);
  const taxId = personal && open.taxId ? maskNumber(open.taxId) : null;
  const registrationNumber =
    personal && open.registrationNumber
      ? maskNumber(open.registrationNumber)
      : null;
  return {
    ...open,
    ...(taxId && { taxId }),
    ...(registrationNumber && { registrationNumber }),
    taxIdMasked: !!taxId,
    registrationNumberMasked: !!registrationNumber,
  };
}
