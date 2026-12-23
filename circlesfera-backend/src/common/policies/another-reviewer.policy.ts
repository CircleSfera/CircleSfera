import { ErrorCode } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { AppException } from '../errors/app.exception.js';

// Whoever took a decision decides neither its appeal, nor again what the
// appeal overturned, while somebody else of the staff can: another identity
// that can sign in now, its second factor set up, and holds the permission, or every permission. Alone, the
// same person decides it.
export async function assertAnotherReviewer(
  prisma: Pick<Prisma.TransactionClient, 'adminIdentity'>,
  decidedById: string | null | undefined,
  adminId: string,
  permission: 'appeals' | 'content',
): Promise<void> {
  if (decidedById !== adminId) return;
  const other = await prisma.adminIdentity.findFirst({
    where: {
      id: { not: adminId },
      status: 'ACTIVE',
      totpEnabled: true,
      AND: [
        {
          OR: [
            { accessExpiresAt: null },
            { accessExpiresAt: { gt: new Date() } },
          ],
        },
        {
          roles: {
            some: {
              role: {
                OR: [
                  { name: 'SUPER_ADMIN' },
                  {
                    permissions: {
                      some: {
                        permission: {
                          key: { in: [permission, 'admins.manage'] },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    },
    select: { id: true },
  });
  if (other) {
    throw AppException.Conflict(
      ErrorCode.APPEAL_NEEDS_ANOTHER_REVIEWER,
      'Somebody else of the staff decides this',
    );
  }
}
