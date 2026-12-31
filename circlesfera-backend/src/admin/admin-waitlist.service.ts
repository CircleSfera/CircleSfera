import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction, Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { goneAs } from '../common/errors/gone-row.js';
import { normalizeEmail } from '../common/utils/email.util.js';
import {
  containsIgnoringCase,
  emailEquals,
} from '../common/utils/like-filter.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AdminAccountRecordService } from './admin-account-record.service.js';
import { type AdminCreateWaitlistEntryDto } from './dto/create-waitlist-entry.dto.js';
import { type UpdateWaitlistEntryDto } from './dto/update-waitlist-entry.dto.js';

const waitlistEntryGone = goneAs(
  ErrorCode.WAITLIST_ENTRY_NOT_FOUND,
  'Waitlist entry not found',
);
const emailOnWaitlist = () =>
  AppException.BadRequest(
    ErrorCode.EMAIL_ALREADY_ON_WAITLIST,
    'Email already on waitlist',
  );

// The Waitlist, as staff keep it.
@Injectable()
export class AdminWaitlistService {
  constructor(
    @Inject(AdminAccountRecordService)
    private readonly record: AdminAccountRecordService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async getWaitlist(page = 1, limit = 10, search?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.WaitlistWhereInput = {};

    if (search) {
      where.OR = [
        { email: containsIgnoringCase(search) },
        { name: containsIgnoringCase(search) },
      ];
    }

    const [entries, total] = await Promise.all([
      this.prisma.waitlist.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.waitlist.count({ where }),
    ]);

    return {
      data: entries,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async createWaitlist(adminId: string, data: AdminCreateWaitlistEntryDto) {
    const existing = await this.prisma.waitlist.findFirst({
      where: emailEquals(data.email),
      select: { id: true },
    });
    if (existing) {
      throw emailOnWaitlist();
    }
    const result = await this.prisma.waitlist.create({
      data: {
        email: normalizeEmail(data.email),
        name: data.name,
      },
    });
    await this.record.logAction(
      adminId,
      AdminAction.UPDATE_WAITLIST,
      'waitlist',
      result.id,
      // Not the email: the log outlives it on the list.
      'Created',
    );
    return result;
  }

  async updateWaitlist(
    adminId: string,
    id: string,
    data: UpdateWaitlistEntryDto,
  ) {
    // Another entry may have the same email in capitals.
    const taken =
      data.email &&
      (await this.prisma.waitlist.findFirst({
        where: { ...emailEquals(data.email), id: { not: id } },
        select: { id: true },
      }));
    if (taken) throw emailOnWaitlist();
    const email = data.email && normalizeEmail(data.email);
    const change = this.prisma.$transaction(async (tx) => {
      // Held until it is written, so that the address compared is the one
      // replaced, whoever else is changing or telling it.
      const [before] = email
        ? await tx.$queryRaw<{ email: string }[]>`
            SELECT "email" FROM "waitlist" WHERE "id" = ${id} FOR UPDATE`
        : [];
      return tx.waitlist.update({
        where: { id },
        data: {
          ...data,
          ...(email && { email }),
          // Another address has not been told of anything.
          ...(before &&
            normalizeEmail(before.email) !== email && { toldOpenAt: null }),
        },
      });
    });
    const result = await change.catch(waitlistEntryGone);
    await this.record.logAction(
      adminId,
      AdminAction.UPDATE_WAITLIST,
      'waitlist',
      id,
      `Changed: ${Object.keys(data).join(', ')}`,
    );
    return result;
  }

  async deleteWaitlist(adminId: string, id: string) {
    // Together: no entry goes without its line in the log, nor the reverse.
    const removal = this.prisma.$transaction(async (tx) => {
      const deleted = await tx.waitlist.delete({ where: { id } });
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.DELETE_WAITLIST,
          targetType: 'waitlist',
          targetId: id,
        },
      });
      return deleted;
    });
    return removal.catch(waitlistEntryGone);
  }
}
