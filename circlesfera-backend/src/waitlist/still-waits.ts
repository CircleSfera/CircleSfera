import { Prisma } from '@prisma/client';

/** Whether one of the Waitlist, as `w`, has no account, in whatever case. */
export const HAS_NO_ACCOUNT = Prisma.sql`
  NOT EXISTS (SELECT 1 FROM "users" u WHERE lower(u."email") = lower(w."email"))
  AND NOT EXISTS (SELECT 1 FROM "sign_ins" s WHERE lower(s."email") = lower(w."email"))`;

/** Those of the Waitlist, as `w`, who still wait for theirs. */
export const STILL_WAITS = Prisma.sql`
  w."status" = 'VALID' AND ${HAS_NO_ACCOUNT}`;
