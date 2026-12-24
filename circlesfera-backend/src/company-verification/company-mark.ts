import { CompanyVerificationStatus } from '@prisma/client';
import type { CryptoService } from '../common/services/crypto.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { hasTeamPlan } from '../team/team-plan.js';
import { openNumbers } from './company-numbers.js';

type Details = {
  legalName: string;
  country: string | null;
  taxId: string | null;
  registrationNumber: string | null;
  domain: string | null;
};

const DETAILS = {
  legalName: true,
  country: true,
  taxId: true,
  registrationNumber: true,
  domain: true,
} as const;

// Applications made before the country was asked are Spanish.
const sameCompany = (a: Details, b: Details) =>
  a.legalName === b.legalName &&
  (a.country ?? 'ES') === (b.country ?? 'ES') &&
  (a.taxId ?? null) === (b.taxId ?? null) &&
  (a.registrationNumber ?? null) === (b.registrationNumber ?? null) &&
  (a.domain ?? null) === (b.domain ?? null);

// Whether a Profile shows "Verified company": a Business Profile on the
// Business plan with an approved verification. Without the plan the mark
// is hidden and the verification kept; it shows again when the plan
// returns. While an application with another legal name, country, tax or
// registration number, or domain waits for staff, the mark is hidden too;
// it comes back if that application is rejected or withdrawn, and only its
// approval replaces the earlier one.
// The numbers are stored encrypted, each time differently: they are compared
// as given. Only whether the mark shows leaves here, never a number.
export async function isVerifiedCompany(
  prisma: Pick<PrismaService, 'companyVerification'>,
  crypto: Pick<CryptoService, 'decrypt'>,
  profile: { id: string; accountType: string; verificationLevel: string },
): Promise<boolean> {
  if (!hasTeamPlan(profile)) return false;
  const [approved, pending] = await Promise.all([
    prisma.companyVerification.findFirst({
      where: {
        profileId: profile.id,
        status: CompanyVerificationStatus.APPROVED,
      },
      orderBy: { decidedAt: 'desc' },
      select: DETAILS,
    }),
    prisma.companyVerification.findFirst({
      where: {
        profileId: profile.id,
        status: CompanyVerificationStatus.PENDING,
      },
      select: DETAILS,
    }),
  ]);
  return nameShown(crypto, approved, pending) !== null;
}

// The legal name of the company of each of these Profiles that shows that
// mark, by Profile; one without the mark is not in it.
export async function verifiedCompanyNames(
  prisma: Pick<PrismaService, 'companyVerification'>,
  crypto: Pick<CryptoService, 'decrypt'>,
  profiles: { id: string; accountType: string; verificationLevel: string }[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const onPlan = profiles.filter(hasTeamPlan).map(({ id }) => id);
  if (onPlan.length === 0) return names;
  const { APPROVED, PENDING } = CompanyVerificationStatus;
  const rows = await prisma.companyVerification.findMany({
    where: {
      profileId: { in: onPlan },
      status: { in: [APPROVED, PENDING] },
    },
    orderBy: { decidedAt: 'desc' },
    select: { ...DETAILS, profileId: true, status: true },
  });
  for (const id of onPlan) {
    const last = (status: CompanyVerificationStatus) =>
      rows.find((row) => row.profileId === id && row.status === status) ?? null;
    const name = nameShown(crypto, last(APPROVED), last(PENDING));
    if (name !== null) names.set(id, name);
  }
  return names;
}

// The name the mark stands for: that of the approved application, unless one
// with other details waits for staff.
function nameShown(
  crypto: Pick<CryptoService, 'decrypt'>,
  approved: Details | null,
  pending: Details | null,
): string | null {
  if (!approved) return null;
  const open = (row: Details) => openNumbers(crypto, row);
  return !pending || sameCompany(open(approved), open(pending))
    ? approved.legalName
    : null;
}
