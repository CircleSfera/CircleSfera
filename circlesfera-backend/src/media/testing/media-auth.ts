import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StoredFilesService } from '../../uploads/services/stored-files.service.js';
import { MediaAuthService } from '../media-auth.service.js';
import { MediaStaffAccess } from '../media-staff-access.js';
import { MediaUsesService } from '../media-uses.service.js';
import { MediaViewerAccess } from '../media-viewer-access.js';

/** The rules of who may open a file, joined as the module joins them. */
export function mediaAuth(
  prisma: PrismaService,
  storedFiles: StoredFilesService,
): MediaAuthService {
  return new MediaAuthService(
    new MediaUsesService(prisma),
    new MediaViewerAccess(prisma),
    new MediaStaffAccess(prisma),
    prisma,
    storedFiles,
  );
}
