import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Cache } from 'cache-manager';
import type { TurnstileService } from '../../abuse/turnstile.service.js';
import type { ModerationEmailsService } from '../../email/moderation-emails.service.js';
import type { NotificationsService } from '../../notifications/notifications.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { AccountErasureService } from '../../users/account-erasure.service.js';
import type { IdentityVerificationService } from '../../users/identity-verification.service.js';
import type { UsersService } from '../../users/users.service.js';
import { AdminAccountRecordService } from '../admin-account-record.service.js';
import { AdminAccountStateService } from '../admin-account-state.service.js';
import { AdminSanctionsService } from '../admin-sanctions.service.js';
import { AdminStaffNotesService } from '../admin-staff-notes.service.js';
import { AdminUsersService } from '../admin-users.service.js';
import { AdminWaitlistService } from '../admin-waitlist.service.js';

/** The services of the staff's accounts screens, joined as the module joins them. */
export function adminUserServices(fakes: {
  prisma: unknown;
  email?: unknown;
  notifications?: unknown;
  cache?: unknown;
  users?: unknown;
  turnstile?: unknown;
  events?: unknown;
  identity?: unknown;
  accountErasure?: unknown;
}) {
  const prisma = fakes.prisma as PrismaService;
  const events = fakes.events as EventEmitter2;
  const record = new AdminAccountRecordService(prisma, fakes.cache as Cache);
  return {
    record,
    users: new AdminUsersService(prisma, fakes.turnstile as TurnstileService),
    accountState: new AdminAccountStateService(
      record,
      prisma,
      fakes.users as UsersService,
      events,
      fakes.identity as IdentityVerificationService,
      fakes.accountErasure as AccountErasureService,
    ),
    sanctions: new AdminSanctionsService(
      record,
      prisma,
      fakes.email as ModerationEmailsService,
      fakes.notifications as NotificationsService,
      events,
    ),
    staffNotes: new AdminStaffNotesService(prisma),
    waitlist: new AdminWaitlistService(record, prisma),
  };
}
