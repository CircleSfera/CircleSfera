import { EU_SOLE_TRADER_VAT_HOLDS_PERSONAL_ID } from '@circlesfera/shared';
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
// every country, with the key and service that keep the documents (owner
// decision, 8 December 2026). Only the application uses them: no query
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

// Whether the VAT number of an application holds the identity number of a
// person: a sole trader's in the member states listed in shared.
export function holdsPersonalId(application: {
  kind: string;
  country: string | null;
}): boolean {
  return (
    application.kind === 'SOLE_TRADER' &&
    (EU_SOLE_TRADER_VAT_HOLDS_PERSONAL_ID as readonly string[]).includes(
      application.country ?? 'ES',
    )
  );
}

// Only the last 4 characters.
export function maskNumber(value: string): string {
  return `${MASK}${value.slice(-4)}`;
}

// What staff see of the numbers: in full, except a VAT number that holds a
// person's identity number, which shows its last 4 characters until a
// member of staff asks for it (recorded).
export function numbersForStaff<
  T extends Numbers & { kind: string; country: string | null },
>(crypto: Open, row: T): T & { taxIdMasked: boolean } {
  const open = openNumbers(crypto, row);
  const masked = holdsPersonalId(row) && !!open.taxId;
  return {
    ...open,
    ...(masked && open.taxId && { taxId: maskNumber(open.taxId) }),
    taxIdMasked: masked,
  };
}
