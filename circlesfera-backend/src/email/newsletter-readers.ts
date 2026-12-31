import type { Prisma } from '@prisma/client';

/**
 * Who takes newsletters: active accounts whose newsletter preference is on
 * (an account with no settings row has the default, on).
 */
export const TAKES_NEWSLETTERS = {
  isActive: true,
  OR: [{ settings: { is: null } }, { settings: { newsletter: true } }],
} satisfies Prisma.UserWhereInput;
