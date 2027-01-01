import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import {
  COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS,
  ErrorCode,
  isEuCountry,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { CompanyVerificationStatus, type Prisma } from '@prisma/client';
import { fileTypeFromBuffer } from 'file-type';
import { AppException } from '../common/errors/app.exception.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hasTeamPlan } from '../team/team-plan.js';
import { askVies, hasDnsProof, hasMetaProof } from './company-checks.js';
import { isValidLocalPart, normalizeDomain } from './company-domain.js';
import {
  type CompanyIdentifiersInput,
  companyIdentifiers,
  isRecentRegistryDocument,
} from './company-identifiers.js';
import { openNumbers, sealNumbers } from './company-numbers.js';
import {
  DOCUMENT_TYPES,
  DOMAIN_META_NAME,
  DOMAIN_TXT_PREFIX,
  EMAIL_CODE_DIGITS,
  EMAIL_CODE_RESEND_MS,
  EMAIL_CODE_TRIES,
  EMAIL_CODE_TTL_MS,
  EMAIL_CODES_PER_DAY,
  EMAIL_CODES_WINDOW_MS,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENTS,
} from './company-verification.constants.js';

const OPEN: CompanyVerificationStatus[] = [
  CompanyVerificationStatus.DRAFT,
  CompanyVerificationStatus.PENDING,
];

// What the owner sees of an application: never the documents' content, the
// code sent by email or its hash.
const PUBLIC_SELECT = {
  id: true,
  status: true,
  kind: true,
  legalName: true,
  country: true,
  taxId: true,
  registrationNumber: true,
  registryDocumentIssuedOn: true,
  domain: true,
  viesValid: true,
  viesName: true,
  viesCheckedAt: true,
  domainToken: true,
  domainProvedAt: true,
  domainProof: true,
  emailAddress: true,
  emailCodeExpiresAt: true,
  emailVerifiedAt: true,
  submittedAt: true,
  decidedAt: true,
  createdAt: true,
  documents: {
    select: {
      id: true,
      fileName: true,
      contentType: true,
      sizeBytes: true,
      createdAt: true,
      keptIfApproved: true,
    },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.CompanyVerificationSelect;

export type CompanyDetails = CompanyIdentifiersInput & {
  legalName: string;
  domain?: string | null;
};

type UploadedDocument = {
  originalname: string;
  size: number;
  buffer: Buffer;
};

// A Business Profile's application to show "Verified company": made by the
// owner of the Profile on the Business plan, with a verified identity.
// Staff decide on it in the Backoffice.
@Injectable()
export class CompanyVerificationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(AccountEmailsService) private readonly email: AccountEmailsService,
  ) {}

  // Whether the Profile in use can apply, and its latest application.
  async status(userId: string, profileId: string) {
    const eligibility = await this.eligibility(userId, profileId);
    // Only the owner of the Profile sees its application.
    const application = !eligibility.isOwner
      ? null
      : await this.prisma.companyVerification.findFirst({
          where: {
            profileId,
            status: { not: CompanyVerificationStatus.WITHDRAWN },
          },
          orderBy: { createdAt: 'desc' },
          select: PUBLIC_SELECT,
        });
    return {
      ...eligibility,
      dnsRecord: application
        ? `${DOMAIN_TXT_PREFIX}${application.domainToken}`
        : null,
      metaTag: application
        ? `<meta name="${DOMAIN_META_NAME}" content="${application.domainToken}">`
        : null,
      // The owner sees the numbers in full: they are theirs.
      application: application && openNumbers(this.crypto, application),
    };
  }

  // Starts the application, or changes the details of the one being filled
  // in. Changing the domain starts its proof again. In the EU, VIES is asked
  // each time the country or the VAT number changes.
  async saveDetails(
    userId: string,
    profileId: string,
    details: CompanyDetails,
  ) {
    await this.assertEligible(userId, profileId);
    const identifiers = companyIdentifiers(details);
    const { country, taxId } = identifiers;
    const domain = details.domain?.trim()
      ? normalizeDomain(details.domain)
      : null;
    if (details.domain?.trim() && !domain) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOMAIN_INVALID,
        'The domain is not valid',
      );
    }
    // A company shows it controls its website; a sole trader may have none.
    if (details.kind === 'COMPANY' && !domain) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOMAIN_INVALID,
        'A company gives the domain of its website',
      );
    }
    const legalName = details.legalName.trim();

    const current = await this.open(profileId);
    if (current && current.status !== CompanyVerificationStatus.DRAFT) {
      throw AppException.Conflict(
        ErrorCode.COMPANY_VERIFICATION_LOCKED,
        'The application was sent',
      );
    }

    // VIES is asked for a new VAT number, or again when it could not
    // answer; never outside the EU, nor without a number.
    const askAgain =
      !current ||
      current.country !== country ||
      openNumbers(this.crypto, current).taxId !== taxId ||
      !current.viesCheckedAt;
    // Stored encrypted.
    const sealed = sealNumbers(this.crypto, identifiers);
    const vies =
      askAgain && taxId && isEuCountry(country)
        ? await askVies(country, taxId)
        : null;
    const viesFields = askAgain
      ? {
          viesValid: vies?.valid ?? null,
          viesName: vies?.name ?? null,
          viesCheckedAt: vies ? new Date() : null,
        }
      : {};
    const domainChanged = !current || current.domain !== domain;
    const domainFields = domainChanged
      ? {
          domainProvedAt: null,
          domainProof: null,
          emailAddress: null,
          emailCodeHash: null,
          emailCodeExpiresAt: null,
          emailCodeTries: 0,
          emailVerifiedAt: null,
        }
      : {};

    if (current) {
      // Written only while still a draft: VIES may have taken seconds, and
      // the application may have been sent meanwhile.
      await this.writeDraft(
        current,
        {
          kind: details.kind,
          legalName,
          ...sealed,
          domain,
          ...viesFields,
          ...domainFields,
        },
        false,
      );
    } else {
      await this.prisma.companyVerification
        .create({
          data: {
            profileId,
            kind: details.kind,
            legalName,
            ...sealed,
            domain,
            domainToken: randomBytes(16).toString('hex'),
            ...viesFields,
          },
        })
        .catch((err: unknown) => {
          // Two starts at once: the other one made the application, which
          // the database keeps to one per Profile.
          if ((err as { code?: string })?.code !== 'P2002') throw err;
        });
    }
    return this.status(userId, profileId);
  }

  // Looks for the DNS record, then the meta tag, with the application's
  // code on its domain.
  async checkDomain(userId: string, profileId: string) {
    await this.assertEligible(userId, profileId);
    const application = await this.draft(profileId);
    if (!application.domain) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOMAIN_INVALID,
        'The application has no domain',
      );
    }
    const proof = (await hasDnsProof(
      application.domain,
      application.domainToken,
    ))
      ? 'DNS'
      : (await hasMetaProof(application.domain, application.domainToken))
        ? 'META'
        : null;
    if (!proof) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOMAIN_NOT_PROVED,
        'Neither the DNS record nor the meta tag was found',
      );
    }
    // Kept only if the domain is still the one that was checked.
    await this.writeDraft(application, {
      domainProvedAt: new Date(),
      domainProof: proof,
    });
    return this.status(userId, profileId);
  }

  // Sends a code to an address on the application's domain, once the
  // domain is proved. A new code replaces the one before, with all its
  // tries; it waits a minute after the last one, and a day allows five.
  async sendEmailCode(userId: string, profileId: string, localPart: string) {
    await this.assertEligible(userId, profileId);
    const application = await this.draft(profileId);
    if (!application.domain || !isValidLocalPart(localPart)) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOMAIN_INVALID,
        'The address is not on the domain',
      );
    }
    if (!application.domainProvedAt) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_VERIFICATION_INCOMPLETE,
        'Prove the domain first',
        { missing: ['domain'] },
      );
    }
    const now = Date.now();
    const lastSent = application.emailCodeSentAt?.getTime() ?? 0;
    if (now - lastSent < EMAIL_CODE_RESEND_MS) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_EMAIL_CODE_WAIT,
        'Wait before asking for a new code',
        { retryAt: new Date(lastSent + EMAIL_CODE_RESEND_MS) },
      );
    }
    const since = application.emailCodeSendsSince?.getTime() ?? 0;
    const newWindow = now - since >= EMAIL_CODES_WINDOW_MS;
    if (!newWindow && application.emailCodeSends >= EMAIL_CODES_PER_DAY) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_EMAIL_CODE_WAIT,
        'Too many codes today',
        { retryAt: new Date(since + EMAIL_CODES_WINDOW_MS) },
      );
    }
    const address = `${localPart.toLowerCase()}@${application.domain}`;
    const code = String(randomInt(0, 10 ** EMAIL_CODE_DIGITS)).padStart(
      EMAIL_CODE_DIGITS,
      '0',
    );
    // Written only if the domain is still the one proved and no other code
    // went out meanwhile.
    await this.writeDraft(
      application,
      {
        emailAddress: address,
        emailCodeHash: this.hashCode(application.id, code),
        emailCodeExpiresAt: new Date(now + EMAIL_CODE_TTL_MS),
        emailCodeTries: 0,
        emailVerifiedAt: null,
        emailCodeSentAt: new Date(now),
        emailCodeSends: newWindow ? 1 : application.emailCodeSends + 1,
        emailCodeSendsSince: newWindow
          ? new Date(now)
          : application.emailCodeSendsSince,
      },
      true,
      { emailCodeSentAt: application.emailCodeSentAt },
    );
    const applicant = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    await this.email.sendCompanyDomainCode(address, code, applicant?.email);
    return this.status(userId, profileId);
  }

  // Checks the code typed back. A try is used before the code is compared,
  // so tries at once cannot pass the limit; five per code.
  async confirmEmailCode(userId: string, profileId: string, code: string) {
    await this.assertEligible(userId, profileId);
    const application = await this.draft(profileId);
    if (
      !application.emailCodeHash ||
      !application.emailCodeExpiresAt ||
      !this.onDomain(application.emailAddress, application.domain)
    ) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_EMAIL_CODE_INVALID,
        'No code was sent',
      );
    }
    const { count: tried } = await this.prisma.companyVerification.updateMany({
      where: {
        id: application.id,
        status: CompanyVerificationStatus.DRAFT,
        domain: application.domain,
        emailCodeHash: application.emailCodeHash,
        emailCodeTries: { lt: EMAIL_CODE_TRIES },
      },
      data: { emailCodeTries: { increment: 1 } },
    });
    if (tried === 0) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_EMAIL_CODE_TRIES,
        'No tries are left for this code',
      );
    }
    const expected = Buffer.from(application.emailCodeHash, 'hex');
    const given = Buffer.from(this.hashCode(application.id, code), 'hex');
    const right =
      application.emailCodeExpiresAt.getTime() > Date.now() &&
      expected.length === given.length &&
      timingSafeEqual(expected, given);
    if (!right) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_EMAIL_CODE_INVALID,
        'The code is wrong or expired',
      );
    }
    await this.writeDraft(
      application,
      {
        emailVerifiedAt: new Date(),
        emailCodeHash: null,
        emailCodeExpiresAt: null,
      },
      true,
      { emailCodeHash: application.emailCodeHash },
    );
    return this.status(userId, profileId);
  }

  // Keeps a document, encrypted: until staff decide, or with the
  // verification when they approve it. PDF, JPG or PNG, told by its content,
  // not by its name.
  async addDocument(
    userId: string,
    profileId: string,
    file: UploadedDocument | undefined,
    toldKept = false,
  ) {
    await this.assertEligible(userId, profileId);
    const application = await this.draft(profileId);
    if (!file?.buffer?.length || file.size > MAX_DOCUMENT_BYTES) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOCUMENT_INVALID,
        'The document is empty or too large',
      );
    }
    const detected = await fileTypeFromBuffer(file.buffer);
    if (
      !detected ||
      !(DOCUMENT_TYPES as readonly string[]).includes(detected.mime)
    ) {
      throw AppException.BadRequest(
        ErrorCode.COMPANY_DOCUMENT_INVALID,
        'Only PDF, JPG and PNG documents are accepted',
      );
    }
    const content = this.crypto.encrypt(file.buffer.toString('base64'));
    // With the application held, so it cannot be sent or withdrawn while
    // the document is added, and two uploads at once cannot pass the limit.
    await this.prisma.$transaction(async (tx) => {
      await this.holdDraft(tx, application.id);
      const count = await tx.companyVerificationDocument.count({
        where: { verificationId: application.id },
      });
      if (count >= MAX_DOCUMENTS) {
        throw AppException.Conflict(
          ErrorCode.COMPANY_DOCUMENTS_FULL,
          `At most ${MAX_DOCUMENTS} documents`,
          { max: MAX_DOCUMENTS },
        );
      }
      await tx.companyVerificationDocument.create({
        data: {
          verificationId: application.id,
          fileName: this.safeFileName(file.originalname, detected.ext),
          contentType: detected.mime,
          sizeBytes: file.size,
          content,
          keptIfApproved: toldKept,
        },
      });
    });
    return this.status(userId, profileId);
  }

  async removeDocument(userId: string, profileId: string, documentId: string) {
    await this.assertEligible(userId, profileId);
    const application = await this.draft(profileId);
    const { count } = await this.prisma.companyVerificationDocument.deleteMany({
      where: {
        id: documentId,
        verificationId: application.id,
        verification: { status: CompanyVerificationStatus.DRAFT },
      },
    });
    if (count === 0) {
      throw AppException.NotFound(
        ErrorCode.COMPANY_VERIFICATION_NOT_FOUND,
        'Document not found',
      );
    }
    return this.status(userId, profileId);
  }

  // Sends the application to staff once every step is done: the documents
  // and, when there is a domain, its proof and the code sent to an address
  // on it. Checked with the application held, as it is then.
  async submit(userId: string, profileId: string) {
    await this.assertEligible(userId, profileId);
    const { id } = await this.draft(profileId);
    await this.prisma.$transaction(async (tx) => {
      await this.holdDraft(tx, id);
      const application = await tx.companyVerification.findUniqueOrThrow({
        where: { id },
      });
      const documents = await tx.companyVerificationDocument.count({
        where: { verificationId: id },
      });
      const missing: string[] = [];
      if (application.domain && !application.domainProvedAt) {
        missing.push('domain');
      }
      if (
        application.domain &&
        (!application.emailVerifiedAt ||
          !this.onDomain(application.emailAddress, application.domain))
      ) {
        missing.push('email');
      }
      if (documents === 0) missing.push('documents');
      if (missing.length > 0) {
        throw AppException.BadRequest(
          ErrorCode.COMPANY_VERIFICATION_INCOMPLETE,
          'The application is not complete',
          { missing },
        );
      }
      // Outside the EU the registry document is still at most 12 months old
      // when it is sent, not only when its day was given. Applications made
      // before the country was asked are Spanish.
      const country = application.country ?? 'ES';
      if (
        !isEuCountry(country) &&
        (!application.registryDocumentIssuedOn ||
          !isRecentRegistryDocument(
            application.registryDocumentIssuedOn,
            new Date(),
          ))
      ) {
        throw AppException.BadRequest(
          ErrorCode.COMPANY_REGISTRY_DATE_INVALID,
          'The registry document is too old',
          { maxAgeMonths: COMPANY_REGISTRY_DOCUMENT_MAX_AGE_MONTHS },
        );
      }
      await tx.companyVerification.update({
        where: { id },
        data: {
          status: CompanyVerificationStatus.PENDING,
          submittedAt: new Date(),
        },
      });
    });
    return this.status(userId, profileId);
  }

  // Withdraws the application being filled in or waiting for staff; its
  // documents are deleted with it, and the moment it was withdrawn is kept.
  async withdraw(userId: string, profileId: string) {
    await this.assertOwner(userId, profileId);
    const application = await this.open(profileId);
    if (!application) {
      throw AppException.NotFound(
        ErrorCode.COMPANY_VERIFICATION_NOT_FOUND,
        'No application to withdraw',
      );
    }
    // The application first, so a document being added waits and then
    // finds it withdrawn.
    await this.prisma.$transaction(async (tx) => {
      // Only while still open: a decision made meanwhile stands.
      const { count } = await tx.companyVerification.updateMany({
        where: { id: application.id, status: { in: OPEN } },
        data: {
          status: CompanyVerificationStatus.WITHDRAWN,
          // It is deleted 12 months after this (purgeExpiredRecords).
          withdrawnAt: new Date(),
          emailCodeHash: null,
          emailCodeExpiresAt: null,
        },
      });
      if (count === 0) {
        throw AppException.Conflict(
          ErrorCode.COMPANY_VERIFICATION_LOCKED,
          'The application was decided meanwhile',
        );
      }
      await tx.companyVerificationDocument.deleteMany({
        where: { verificationId: application.id },
      });
    });
    return this.status(userId, profileId);
  }

  private async eligibility(userId: string, profileId: string) {
    const profile = await this.prisma.profile.findFirst({
      where: { id: profileId || '__no_profile__', userId },
      select: {
        accountType: true,
        verificationLevel: true,
        user: { select: { identityVerifiedAt: true } },
      },
    });
    return {
      isOwner: !!profile,
      onBusinessPlan: !!profile && hasTeamPlan(profile),
      identityVerified: !!profile?.user?.identityVerifiedAt,
    };
  }

  private async assertOwner(userId: string, profileId: string) {
    const { isOwner } = await this.eligibility(userId, profileId);
    if (!isOwner) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }
  }

  // The owner of a Business Profile on the Business plan, whose identity
  // is verified.
  private async assertEligible(userId: string, profileId: string) {
    const { isOwner, onBusinessPlan, identityVerified } =
      await this.eligibility(userId, profileId);
    if (!isOwner) {
      throw AppException.NotFound(
        ErrorCode.PROFILE_NOT_FOUND,
        'Profile not found',
      );
    }
    if (!onBusinessPlan) {
      throw AppException.Forbidden(
        ErrorCode.PLAN_REQUIRED,
        'Company verification comes with the Business plan',
        { plan: 'Business' },
      );
    }
    if (!identityVerified) {
      throw AppException.Forbidden(
        ErrorCode.IDENTITY_VERIFICATION_REQUIRED,
        'Verify your identity first',
      );
    }
  }

  private open(profileId: string) {
    return this.prisma.companyVerification.findFirst({
      where: { profileId, status: { in: OPEN } },
    });
  }

  // The application being filled in; one already sent cannot change.
  private async draft(profileId: string) {
    const application = await this.open(profileId);
    if (!application) {
      throw AppException.NotFound(
        ErrorCode.COMPANY_VERIFICATION_NOT_FOUND,
        'No application',
      );
    }
    if (application.status !== CompanyVerificationStatus.DRAFT) {
      throw AppException.Conflict(
        ErrorCode.COMPANY_VERIFICATION_LOCKED,
        'The application was sent',
      );
    }
    return application;
  }

  // Writes to the application only while it is still the draft that was
  // read: still a draft, with the same domain when `sameDomain`, and with
  // the same values in `unchanged`. Otherwise something changed it since,
  // and nothing is written.
  private async writeDraft(
    application: { id: string; domain: string | null },
    data: Prisma.CompanyVerificationUpdateManyMutationInput,
    sameDomain = true,
    unchanged: Prisma.CompanyVerificationWhereInput = {},
  ) {
    const { count } = await this.prisma.companyVerification.updateMany({
      where: {
        id: application.id,
        status: CompanyVerificationStatus.DRAFT,
        ...(sameDomain && { domain: application.domain }),
        ...unchanged,
      },
      data,
    });
    if (count === 0) {
      throw AppException.Conflict(
        ErrorCode.COMPANY_VERIFICATION_LOCKED,
        'The application changed meanwhile',
      );
    }
  }

  // Holds the draft for the rest of the transaction; refused when it is no
  // longer a draft.
  private async holdDraft(tx: Prisma.TransactionClient, id: string) {
    const { count } = await tx.companyVerification.updateMany({
      where: { id, status: CompanyVerificationStatus.DRAFT },
      data: { updatedAt: new Date() },
    });
    if (count === 0) {
      throw AppException.Conflict(
        ErrorCode.COMPANY_VERIFICATION_LOCKED,
        'The application was sent',
      );
    }
  }

  // Whether an address is on the domain the application has now.
  private onDomain(address: string | null, domain: string | null) {
    return !!address && !!domain && address.endsWith(`@${domain}`);
  }

  private hashCode(applicationId: string, code: string) {
    return createHash('sha256')
      .update(`${applicationId}:${code.trim()}`)
      .digest('hex');
  }

  // A name for staff to recognise the file: letters, digits, dots, dashes
  // and underscores, at most 100 characters, with the extension of its
  // content.
  private safeFileName(original: string, ext: string) {
    const base = (original || 'document')
      .replace(/\.[^.]*$/, '')
      .replace(/[^\p{L}\p{N}._-]+/gu, '_')
      .slice(0, 90);
    return `${base || 'document'}.${ext}`;
  }
}
