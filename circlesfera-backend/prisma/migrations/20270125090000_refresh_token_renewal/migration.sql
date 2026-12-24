-- Which renewal replaced a refresh token, so that the same one sent again is
-- told from a stolen token. Empty for those replaced before. A new column
-- only: additive, the image before this one never names it.

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "renewalId" TEXT;
