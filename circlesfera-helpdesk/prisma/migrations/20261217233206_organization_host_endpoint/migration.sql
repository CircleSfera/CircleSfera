-- Where the Help Desk calls each organization's own product (its host): the
-- base URL of its endpoint, the secret the calls are signed with, and the
-- secret it replaced with the time until which calls are still signed with
-- it too. The secrets are kept encrypted. Nullable columns only; nothing
-- existing is changed.

-- AlterTable
ALTER TABLE "helpdesk_organizations" ADD COLUMN     "hostBaseUrl" TEXT,
ADD COLUMN     "hostSigningSecret" TEXT,
ADD COLUMN     "hostSigningSecretPrevious" TEXT,
ADD COLUMN     "hostSigningSecretPreviousUntil" TIMESTAMP(3);
