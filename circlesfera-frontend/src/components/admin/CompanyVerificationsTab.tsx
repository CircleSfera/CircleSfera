import { isEuCountry } from '@circlesfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, FileText, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type CompanyRejectionReason,
  companyVerificationStaffApi,
  type StaffCompanyApplication,
} from '../../services/companyVerification.service';
import { apiErrorCode, apiErrorMessage } from '../../utils/apiErrorMessage';
import { countryName } from '../../utils/countries';
import { formatDay } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import { LoadingSpinner } from '../LoadingStates';
import { Button } from '../ui';
import { BUTTON_GROUP } from '../ui/buttonWidth';
import { Textarea } from '../ui/Textarea';
import { ADMIN_PAGE_LIST_STATE, AdminEmptyState } from './AdminEmptyState';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminSegmentedControl } from './AdminSegmentedControl';
import { adminToast } from './adminToast';
import { KeptCompanies } from './KeptCompanies';
import { openFileTab } from './openFileTab';

const REASONS: CompanyRejectionReason[] = [
  'DOCUMENTS_UNREADABLE',
  'DOCUMENTS_NOT_ACCEPTED',
  'DETAILS_DO_NOT_MATCH',
  'NAME_NOT_IDENTITY',
  'OTHER',
];
const NOTE_MAX = 500;

// Company verification in the Backoffice: the applications waiting, and the
// approved ones kept as proof.
export default function CompanyVerificationsTab() {
  const { t } = useTranslation();
  const [view, setView] = useState('waiting');
  return (
    <div className="space-y-2.5">
      <AdminPageHeader title={t('admin.company_verifications.title')} />
      <AdminSegmentedControl
        value={view}
        onChange={setView}
        options={[
          {
            value: 'waiting',
            label: t('admin.company_verifications.view_waiting'),
          },
          { value: 'kept', label: t('admin.company_verifications.view_kept') },
        ]}
      />
      {view === 'kept' ? <KeptCompanies /> : <WaitingCompanies />}
    </div>
  );
}

// The company verifications waiting for staff, oldest first. A rejection
// deletes the documents and an approval keeps them; the person is told in the
// app and by email.
function WaitingCompanies() {
  const { t } = useTranslation();
  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: queryKeys.admin('company-verifications'),
    queryFn: () => companyVerificationStaffApi.queue(),
  });
  const items = data?.items ?? [];

  const rows = (
    <div className="space-y-2">
      {items.map((application) => (
        <ApplicationCard key={application.id} application={application} />
      ))}
    </div>
  );

  return (
    <div className="space-y-2.5">
      {items.length > 0 ? (
        <p className="text-xs text-white/60">
          {t('admin.company_verifications.subtitle', {
            count: data?.total ?? 0,
          })}
        </p>
      ) : null}
      {isError ? (
        <div className={ADMIN_PAGE_LIST_STATE}>
          <AdminEmptyState
            icon={Briefcase}
            title={t('admin.company_verifications.load_failed')}
            action={
              <Button
                type="button"
                variant="secondary"
                isLoading={isFetching}
                onClick={() => void refetch()}
              >
                <RefreshCw size={14} aria-hidden />
                {t('admin.company_verifications.retry')}
              </Button>
            }
          />
        </div>
      ) : isLoading ? (
        <div className="flex justify-center py-12">
          <LoadingSpinner size="md" />
        </div>
      ) : items.length === 0 ? (
        <div className={ADMIN_PAGE_LIST_STATE}>
          <AdminEmptyState
            icon={Briefcase}
            title={t('admin.company_verifications.empty_title')}
            description={t('admin.company_verifications.empty_description')}
          />
        </div>
      ) : (
        // The same cards on a phone and a wide screen: drawn once.
        rows
      )}
    </div>
  );
}

function ApplicationCard({
  application,
}: {
  application: StaffCompanyApplication;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<CompanyRejectionReason>(
    'DOCUMENTS_UNREADABLE',
  );
  const [note, setNote] = useState('');
  // Read when asked, kept only on this screen.
  const [identityName, setIdentityName] = useState<
    { firstName: string; lastName: string } | null | undefined
  >(undefined);
  const readName = useMutation({
    mutationFn: () => companyVerificationStaffApi.identityName(application.id),
    gcTime: 0,
    onSuccess: (res) => setIdentityName(res.name),
    onError: (err) =>
      adminToast(
        apiErrorMessage(
          err,
          t,
          'admin.company_verifications.identity_name_failed',
        ),
        'error',
      ),
  });
  // Applications made before the country was asked are Spanish.
  const country = application.country ?? 'ES';
  const eu = isEuCountry(country);
  // A sole trader's number, in any country, comes masked; read in full
  // when asked (the server records it), kept only on this screen.
  const [fullNumbers, setFullNumbers] = useState<{
    taxId: string | null;
    registrationNumber: string | null;
  } | null>(null);
  const readNumber = useMutation({
    mutationFn: () => companyVerificationStaffApi.number(application.id),
    gcTime: 0,
    onSuccess: (res) => setFullNumbers(res),
    onError: (err) =>
      adminToast(
        apiErrorMessage(
          err,
          t,
          eu
            ? 'admin.company_verifications.tax_id_failed'
            : 'admin.company_verifications.registration_number_failed',
        ),
        'error',
      ),
  });
  // In the EU the VAT number, elsewhere the tax or registration number; a
  // sole trader outside Spain may give none.
  const numberHidden =
    (eu ? application.taxIdMasked : application.registrationNumberMasked) &&
    fullNumbers === null;
  const number = eu
    ? (fullNumbers?.taxId ?? application.taxId)
    : (fullNumbers?.registrationNumber ?? application.registrationNumber);

  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      companyVerificationStaffApi.decide(
        application.id,
        approve
          ? { approve: true }
          : { approve: false, reason, note: note.trim() || undefined },
      ),
    onSuccess: (res, approve) => {
      adminToast(
        t(
          approve
            ? // Those uploaded before keeping them was said are deleted.
              res.documents.length === 0
              ? 'admin.company_verifications.approved_without_documents'
              : res.documents.length < application.documents.length
                ? 'admin.company_verifications.approved_some_documents'
                : 'admin.company_verifications.approved'
            : 'admin.company_verifications.rejected',
        ),
        'success',
      );
      queryClient.invalidateQueries({
        queryKey: queryKeys.admin('company-verifications'),
      });
    },
    onError: (err) =>
      adminToast(
        // The text of this code tells the company to withdraw its request.
        apiErrorCode(err) === 'COMPANY_VERIFICATION_LOCKED'
          ? t('admin.company_verifications.already_decided')
          : apiErrorMessage(
              err,
              t,
              'admin.company_verifications.decide_failed',
            ),
        'error',
      ),
  });

  const open = async (documentId: string) => {
    const result = await openFileTab(() =>
      companyVerificationStaffApi.document(application.id, documentId),
    );
    if (result !== 'opened') {
      adminToast(t(`admin.company_verifications.document_${result}`), 'error');
    }
  };

  const yes = t('admin.company_verifications.yes');
  const no = t('admin.company_verifications.no');
  // A calendar day, kept at midnight UTC: read in UTC so no time zone moves
  // it to the day before.
  const issuedOn = application.registryDocumentIssuedOn
    ? new Date(application.registryDocumentIssuedOn).toLocaleDateString(
        i18n.language,
        { dateStyle: 'medium', timeZone: 'UTC' },
      )
    : null;
  const fact = (label: string, value: string) => (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
      <dt className="shrink-0 text-xs text-white/60 sm:w-40">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-white">{value}</dd>
    </div>
  );

  return (
    <article
      className="space-y-3 rounded-xl border border-white/10 bg-white/[0.03] p-4"
      data-testid={`company-application-${application.id}`}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-white">
          {application.legalName}
        </h3>
        <span className="text-xs text-white/60">
          @{application.profile.username} ·{' '}
          {application.submittedAt
            ? formatDay(application.submittedAt, i18n.language)
            : ''}
        </span>
      </header>
      <dl className="space-y-1.5">
        {fact(
          t('admin.company_verifications.kind'),
          t(`admin.company_verifications.kinds.${application.kind}`),
        )}
        {fact(
          t('admin.company_verifications.country'),
          `${countryName(country, i18n.language)} (${country})`,
        )}
        {fact(
          eu
            ? t('admin.company_verifications.tax_id')
            : t('admin.company_verifications.registration_number'),
          number
            ? numberHidden
              ? `${number} · ${t('admin.company_verifications.tax_id_masked')}`
              : number
            : t('admin.company_verifications.number_none'),
        )}
        {issuedOn
          ? fact(t('admin.company_verifications.registry_issued_on'), issuedOn)
          : null}
        {fact(
          t('admin.company_verifications.vies'),
          // VIES is asked only about a VAT number of the EU.
          !eu || !application.taxId
            ? t('admin.company_verifications.vies_not_asked')
            : application.viesValid === null
              ? t('admin.company_verifications.vies_unknown')
              : application.viesValid
                ? `${yes}${application.viesName ? ` · ${application.viesName}` : ''}`
                : no,
        )}
        {fact(
          t('admin.company_verifications.domain'),
          application.domain
            ? `${application.domain} · ${
                application.domainProof
                  ? t(
                      `admin.company_verifications.proof_${application.domainProof}`,
                    )
                  : no
              }`
            : t('admin.company_verifications.no_domain'),
        )}
        {application.domain
          ? fact(
              t('admin.company_verifications.email'),
              application.emailVerifiedAt && application.emailAddress
                ? application.emailAddress
                : no,
            )
          : null}
        {fact(
          t('admin.company_verifications.identity'),
          application.profile.user?.identityVerifiedAt ? yes : no,
        )}
        {identityName !== undefined
          ? fact(
              t('admin.company_verifications.identity_name'),
              identityName
                ? `${identityName.firstName} ${identityName.lastName}`.trim()
                : t('admin.company_verifications.identity_name_none'),
            )
          : null}
      </dl>
      {numberHidden ||
      (application.kind === 'SOLE_TRADER' && identityName === undefined) ? (
        <div className={BUTTON_GROUP}>
          {numberHidden ? (
            <Button
              type="button"
              variant="secondary"
              isLoading={readNumber.isPending}
              onClick={() => readNumber.mutate()}
            >
              {t(
                eu
                  ? 'admin.company_verifications.show_tax_id'
                  : 'admin.company_verifications.show_registration_number',
              )}
            </Button>
          ) : null}
          {application.kind === 'SOLE_TRADER' && identityName === undefined ? (
            <Button
              type="button"
              variant="secondary"
              isLoading={readName.isPending}
              onClick={() => readName.mutate()}
            >
              {t('admin.company_verifications.show_identity_name')}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className={BUTTON_GROUP}>
        {application.documents.map((doc) => (
          <Button
            key={doc.id}
            type="button"
            variant="secondary"
            onClick={() => void open(doc.id)}
          >
            <FileText size={14} aria-hidden />
            {doc.fileName}
          </Button>
        ))}
      </div>

      {rejecting ? (
        <div className="space-y-2">
          <label
            className="block text-xs text-white/60"
            htmlFor={`reason-${application.id}`}
          >
            {t('admin.company_verifications.reason')}
          </label>
          <select
            id={`reason-${application.id}`}
            value={reason}
            onChange={(e) =>
              setReason(e.target.value as CompanyRejectionReason)
            }
            className="min-h-12 w-full rounded-xl border border-white/10 bg-surface-raised px-3 text-sm text-white"
          >
            {REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`admin.company_verifications.reasons.${r}`)}
              </option>
            ))}
          </select>
          <Textarea
            label={t('admin.company_verifications.note')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            rows={3}
          />
          <div className={BUTTON_GROUP}>
            <Button
              type="button"
              variant="danger"
              isLoading={decide.isPending}
              onClick={() => decide.mutate(false)}
            >
              {t('admin.company_verifications.confirm_reject')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setRejecting(false)}
            >
              {t('admin.company_verifications.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className={BUTTON_GROUP}>
          <Button
            type="button"
            variant="primary"
            isLoading={decide.isPending}
            onClick={() => decide.mutate(true)}
          >
            {t('admin.company_verifications.approve')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setRejecting(true)}
          >
            {t('admin.company_verifications.reject')}
          </Button>
        </div>
      )}
    </article>
  );
}
