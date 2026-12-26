import { Prisma } from '@prisma/client';

/** Those of the Waitlist, as `w`, who have no account yet, in whatever case. */
export const STILL_WAITS = Prisma.sql`
  w."status" = 'VALID'
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE lower(u."email") = lower(w."email"))
  AND NOT EXISTS (SELECT 1 FROM "sign_ins" s WHERE lower(s."email") = lower(w."email"))`;
