-- Where the Help Desk calls each organization's own product (its host): the
-- base URL of its endpoint, the secret the calls are signed with, and the
-- secrets it replaced with the time until which calls are still signed with
-- them too. The secrets are kept encrypted. New columns only, nullable or
-- with a default; nothing existing is changed.

-- AlterTable
ALTER TABLE "helpdesk_organizations" ADD COLUMN     "hostBaseUrl" TEXT,
ADD COLUMN     "hostSigningSecret" TEXT,
ADD COLUMN     "hostSigningSecretPreviousUntil" TIMESTAMP(3),
ADD COLUMN     "hostSigningSecretsPrevious" TEXT[] DEFAULT ARRAY[]::TEXT[];
