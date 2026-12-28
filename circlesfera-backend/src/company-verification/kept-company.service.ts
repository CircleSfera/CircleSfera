import { type CompanyProofReason, ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction, type Prisma } from '@prisma/client';
import { COMPANY_VERIFICATION_CLOSED_RETENTION_MONTHS } from '../common/constants/data-retention.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { containsIgnoringCase } from '../common/utils/like-filter.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { numbersForStaff } from './company-numbers.js';
import { keptAsProof } from './company-retention.js';

const RESULTS = 20;

// Enough to tell which verification it is: neither its numbers nor anything
// of its documents, which are opened apart and with a reason. Not even their
// names, which are the uploader's and may hold a number.
const KEPT_SELECT = {
  id: true,
  status: true,
  kind: true,
  legalName: true,
  country: true,
  domain: true,
  decidedAt: true,
  endedAt: true,
  profile: { select: { username: true } },
  documents: {
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.CompanyVerificationSelect;

// The day an ended verification is deleted: whole calendar months after it
// ended. In a month that lacks that day it is the first of the next one, as
// the daily deletion, which counts back from its own day, never comes before.
function deletedFrom(endedAt: Date): Date {
  const day = new Date(endedAt);
  day.setUTCMonth(
    day.getUTCMonth() + COMPANY_VERIFICATION_CLOSED_RETENTION_MONTHS,
  );
  return day;
}

// The approved verifications that are kept as proof, also once their account
// is erased. Staff find one when there is a claim, and open what it holds
// only with a reason; each opening is recorded with it, never with what was
// read.
@Injectable()
export class KeptCompanyService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

  // By legal name, domain or username, the last decided first. `after` is the
  // last one already seen: those that follow it are read.
  async search(text: string, after?: string) {
    const matches = containsIgnoringCase(text);
    const found = await this.prisma.companyVerification.findMany({
      where: {
        ...keptAsProof,
        OR: [
          { legalName: matches },
          { domain: matches },
          { profile: { is: { username: matches } } },
        ],
      },
      orderBy: [{ decidedAt: 'desc' }, { id: 'asc' }],
      take: RESULTS + 1,
      ...(after && { cursor: { id: after }, skip: 1 }),
      select: KEPT_SELECT,
    });
    return {
      items: found.slice(0, RESULTS).map(({ endedAt, profile, ...item }) => ({
        ...item,
        endedAt,
        deletedFrom: endedAt && deletedFrom(endedAt),
        username: profile?.username ?? null,
      })),
      more: found.length > RESULTS,
    };
  }

  async document(
    adminId: string,
    id: string,
    documentId: string,
    reason: CompanyProofReason,
  ) {
    const document = await this.prisma.companyVerificationDocument.findFirst({
      where: {
        id: documentId,
        verificationId: id,
        verification: { is: keptAsProof },
      },
      select: { fileName: true, contentType: true, content: true },
    });
    if (!document) throw this.notFound();
    await this.record(
      adminId,
      id,
      AdminAction.COMPANY_DOCUMENT_VIEWED,
      `Kept document ${documentId}. Reason: ${reason}`,
    );
    return {
      fileName: document.fileName,
      contentType: document.contentType,
      content: Buffer.from(this.crypto.decrypt(document.content), 'base64'),
    };
  }

  // A company's in full; a sole trader's, which is the person's, only its
  // last characters: in full it is read only while the application waits.
  async number(adminId: string, id: string, reason: CompanyProofReason) {
    const verification = await this.prisma.companyVerification.findFirst({
      where: { id, ...keptAsProof },
      select: { kind: true, taxId: true, registrationNumber: true },
    });
    if (!verification) throw this.notFound();
    await this.record(
      adminId,
      id,
      AdminAction.COMPANY_IDENTITY_VIEWED,
      `Kept number. Reason: ${reason}`,
    );
    const { taxId, registrationNumber } = numbersForStaff(
      this.crypto,
      verification,
    );
    return { taxId, registrationNumber };
  }

  // Written before anything is shown: without the record, nothing opens.
  private async record(
    adminId: string,
    targetId: string,
    action: AdminAction,
    details: string,
  ) {
    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action,
        targetType: 'company_verification',
        targetId,
        details,
      },
    });
  }

  private notFound() {
    return AppException.NotFound(
      ErrorCode.COMPANY_VERIFICATION_NOT_FOUND,
      'Not found',
    );
  }
}
