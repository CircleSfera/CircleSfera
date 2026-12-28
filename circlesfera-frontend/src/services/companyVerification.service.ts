import type { CompanyProofReason } from '@circlesfera/shared';
import { apiClient } from './api';

export type CompanyKind = 'COMPANY' | 'SOLE_TRADER';
export type CompanyVerificationStatus =
  'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'REPLACED';
export type CompanyRejectionReason =
  | 'DOCUMENTS_UNREADABLE'
  | 'DOCUMENTS_NOT_ACCEPTED'
  | 'DETAILS_DO_NOT_MATCH'
  | 'NAME_NOT_IDENTITY'
  | 'OTHER';

export interface CompanyDocument {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
  // Whether it is kept when the application is approved: not one uploaded
  // before the form said so.
  keptIfApproved?: boolean;
}

export interface CompanyApplication {
  id: string;
  status: CompanyVerificationStatus;
  kind: CompanyKind;
  legalName: string;
  // Where the company is registered, ISO 3166-1 alpha-2; null on
  // applications made before it was asked, which are all Spanish.
  country: string | null;
  // In a member state of the EU, the VAT number without its prefix (in
  // Spain the CIF, NIF or NIE). Null outside the EU, and for a sole trader
  // outside Spain who gives none.
  taxId: string | null;
  // Outside the EU, the tax or registration number; null for a sole trader
  // who gives none.
  registrationNumber: string | null;
  // The day the registry document was issued, as an ISO date-time at
  // midnight UTC; required outside the EU.
  registryDocumentIssuedOn: string | null;
  domain: string | null;
  viesValid: boolean | null;
  domainProvedAt: string | null;
  emailAddress: string | null;
  emailCodeExpiresAt: string | null;
  emailVerifiedAt: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  rejectionReason?: CompanyRejectionReason | null;
  rejectionNote?: string | null;
  documents: CompanyDocument[];
}

// Where the Profile in use stands with company verification.
export interface CompanyVerificationStatusView {
  isOwner: boolean;
  onBusinessPlan: boolean;
  identityVerified: boolean;
  dnsRecord: string | null;
  metaTag: string | null;
  application: CompanyApplication | null;
}

export interface CompanyDetails {
  kind: CompanyKind;
  legalName: string;
  country: string;
  // The number the country asks for, the other null (see CompanyApplication).
  taxId: string | null;
  registrationNumber: string | null;
  // YYYY-MM-DD; outside the EU only.
  registryDocumentIssuedOn: string | null;
  domain: string | null;
}

const BASE = '/company-verification';

// The company verification of the Business Profile in use, by its owner.
export const companyVerificationApi = {
  async status(): Promise<CompanyVerificationStatusView> {
    const { data } = await apiClient.get(BASE);
    return data;
  },
  async saveDetails(details: CompanyDetails) {
    const { data } = await apiClient.put(BASE, details);
    return data as CompanyVerificationStatusView;
  },
  async checkDomain() {
    const { data } = await apiClient.post(`${BASE}/domain/check`);
    return data as CompanyVerificationStatusView;
  },
  async sendEmailCode(localPart: string) {
    const { data } = await apiClient.post(`${BASE}/domain/email`, {
      localPart,
    });
    return data as CompanyVerificationStatusView;
  },
  async confirmEmailCode(code: string) {
    const { data } = await apiClient.post(`${BASE}/domain/email/confirm`, {
      code,
    });
    return data as CompanyVerificationStatusView;
  },
  async addDocument(file: File) {
    const form = new FormData();
    form.append('file', file);
    const { data } = await apiClient.post(`${BASE}/documents`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      // The form says that the documents of an approved application are kept.
      params: { toldKept: true },
    });
    return data as CompanyVerificationStatusView;
  },
  async removeDocument(id: string) {
    const { data } = await apiClient.delete(`${BASE}/documents/${id}`);
    return data as CompanyVerificationStatusView;
  },
  async submit() {
    const { data } = await apiClient.post(`${BASE}/submit`);
    return data as CompanyVerificationStatusView;
  },
  async withdraw() {
    const { data } = await apiClient.post(`${BASE}/withdraw`);
    return data as CompanyVerificationStatusView;
  },
};

// What staff see of an application in the Backoffice.
export interface StaffCompanyApplication extends CompanyApplication {
  // A sole trader's number, in any country, comes with its last 4
  // characters only: the VAT number in the EU, the tax or registration
  // number elsewhere. Staff ask for it in full (recorded).
  taxIdMasked: boolean;
  registrationNumberMasked: boolean;
  viesName: string | null;
  domainProof: 'DNS' | 'META' | null;
  profile: {
    id: string;
    username: string;
    accountType: string;
    verificationLevel: string;
    user: { identityVerifiedAt: string | null } | null;
  };
}

// An approved verification kept as proof, as staff find it: neither its
// numbers nor its documents, which are opened with a reason.
export interface KeptCompany {
  id: string;
  status: 'APPROVED' | 'REPLACED';
  kind: CompanyKind;
  legalName: string;
  country: string | null;
  domain: string | null;
  decidedAt: string | null;
  // Null while it stands.
  endedAt: string | null;
  deletedFrom: string | null;
  // Null once the account is gone.
  username: string | null;
  documents: { id: string }[];
}

export interface CompanyDecision {
  approve: boolean;
  reason?: CompanyRejectionReason;
  note?: string;
}

// Staff with the company-verification permission, in the Backoffice.
export const companyVerificationStaffApi = {
  async queue(): Promise<{ items: StaffCompanyApplication[]; total: number }> {
    const { data } = await apiClient.get('admin/company-verifications');
    return data;
  },
  // A document, as a file the Backoffice opens; never stored by the app.
  async document(id: string, documentId: string): Promise<Blob> {
    const { data } = await apiClient.get(
      `admin/company-verifications/${id}/documents/${documentId}`,
      { responseType: 'blob' },
    );
    return data;
  },
  // The verified name of the person behind a sole trader, read when asked.
  async identityName(
    id: string,
  ): Promise<{ name: { firstName: string; lastName: string } | null }> {
    const { data } = await apiClient.get(
      `admin/company-verifications/${id}/identity-name`,
    );
    return data;
  },
  // A masked number, VAT or registration, in full, read when asked; never
  // stored by the app.
  async number(
    id: string,
  ): Promise<{ taxId: string | null; registrationNumber: string | null }> {
    const { data } = await apiClient.get(
      `admin/company-verifications/${id}/number`,
    );
    return data;
  },
  // `after` is the last one already shown, to read those that follow it.
  async searchKept(
    text: string,
    after?: string,
  ): Promise<{ items: KeptCompany[]; more: boolean }> {
    const { data } = await apiClient.post(
      `admin/company-verifications/kept/search`,
      { text, after },
    );
    return data;
  },
  // The number or a document of a kept one; the server records the reason.
  async keptNumber(
    id: string,
    reason: CompanyProofReason,
  ): Promise<{ taxId: string | null; registrationNumber: string | null }> {
    const { data } = await apiClient.post(
      `admin/company-verifications/kept/${id}/number`,
      {
        reason,
      },
    );
    return data;
  },
  async keptDocument(
    id: string,
    documentId: string,
    reason: CompanyProofReason,
  ): Promise<Blob> {
    const { data } = await apiClient.post(
      `admin/company-verifications/kept/${id}/documents/${documentId}`,
      { reason },
      { responseType: 'blob' },
    );
    return data;
  },
  async decide(id: string, decision: CompanyDecision) {
    const { data } = await apiClient.post(
      `admin/company-verifications/${id}/decision`,
      decision,
    );
    return data as StaffCompanyApplication;
  },
};
