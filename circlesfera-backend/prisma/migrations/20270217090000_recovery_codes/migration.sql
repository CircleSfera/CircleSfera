-- The codes that take the place of the authenticator app of a sign-in when the
-- phone is lost. Only a keyed fingerprint of each is kept. A sign-in that has
-- its second step on already has none until the person makes them. The previous
-- image ignores the table.
CREATE TABLE "recovery_codes" (
    "id" TEXT NOT NULL,
    "signInId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "recovery_codes_signInId_codeHash_key" ON "recovery_codes"("signInId", "codeHash");

ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_signInId_fkey" FOREIGN KEY ("signInId") REFERENCES "sign_ins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
