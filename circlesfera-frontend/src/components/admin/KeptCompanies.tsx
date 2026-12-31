import {
  COMPANY_PROOF_REASONS,
  COMPANY_PROOF_SEARCH_MIN,
  type CompanyProofReason,
  isEuCountry,
} from '@circlesfera/shared';
import { useMutation } from '@tanstack/react-query';
import { Briefcase, FileText } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  companyVerificationStaffApi,
  type KeptCompany,
} from '../../services/companyVerification.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { countryName } from '../../utils/countries';
import { formatDay } from '../../utils/format';
import { Button, Input, Select } from '../ui';
import { BUTTON_ROW, FIELD_COLUMN } from '../ui/buttonWidth';
import { ADMIN_PAGE_LIST_STATE, AdminEmptyState } from './AdminEmptyState';
import { adminToast } from './adminToast';
import { openFileTab } from './openFileTab';

// The approved verifications kept as proof: staff look for one when there is
// a claim, and give a reason before opening what it holds. Nothing found is
// kept once the view is left.
export function KeptCompanies() {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{
    wanted: string;
    items: KeptCompany[];
    more: boolean;
  }>();
  const search = useMutation({
    mutationFn: ({ wanted, after }: { wanted: string; after?: string }) =>
      companyVerificationStaffApi.searchKept(wanted, after),
    gcTime: 0,
    onSuccess: ({ items, more }, { wanted, after }) =>
      setFound((shown) => ({
        wanted,
        items: after ? [...(shown?.items ?? []), ...items] : items,
        more,
      })),
    onError: (err) =>
      adminToast(
        apiErrorMessage(
          err,
          t,
          'admin.company_verifications.kept.search_failed',
        ),
        'error',
      ),
  });
  const wanted = text.trim();

  return (
    <div className="space-y-4">
      <form
        className={FIELD_COLUMN}
        onSubmit={(e) => {
          e.preventDefault();
          if (wanted.length >= COMPANY_PROOF_SEARCH_MIN)
            search.mutate({ wanted });
        }}
      >
        <Input
          type="search"
          label={t('admin.company_verifications.kept.search')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={100}
          autoComplete="off"
        />
        <div className={BUTTON_ROW}>
          <Button
            type="submit"
            variant="primary"
            isLoading={search.isPending && !search.variables.after}
            disabled={
              search.isPending || wanted.length < COMPANY_PROOF_SEARCH_MIN
            }
          >
            {t('admin.company_verifications.kept.search_action')}
          </Button>
        </div>
      </form>
      {found?.items.length === 0 ? (
        <div className={ADMIN_PAGE_LIST_STATE}>
          <AdminEmptyState
            icon={Briefcase}
            title={t('admin.company_verifications.kept.none_title')}
            description={t('admin.company_verifications.kept.none_description')}
          />
        </div>
      ) : null}
      {found?.items.length ? (
        <div className="flex flex-wrap items-start justify-center gap-4">
          {found.items.map((company) => (
            <KeptCard key={company.id} company={company} />
          ))}
        </div>
      ) : null}
      {found?.more ? (
        <div className={BUTTON_ROW}>
          <Button
            type="button"
            variant="secondary"
            isLoading={search.isPending && Boolean(search.variables.after)}
            disabled={search.isPending}
            onClick={() =>
              search.mutate({
                wanted: found.wanted,
                after: found.items.at(-1)?.id,
              })
            }
          >
            {t('admin.company_verifications.kept.more')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function KeptCard({ company }: { company: KeptCompany }) {
  const { t, i18n } = useTranslation();
  const [reason, setReason] = useState<CompanyProofReason | ''>('');
  const country = company.country ?? 'ES';
  const day = (value: string) => formatDay(value, i18n.language);

  // Read when asked, kept only on this screen.
  const readNumber = useMutation({
    mutationFn: (why: CompanyProofReason) =>
      companyVerificationStaffApi.keptNumber(company.id, why),
    gcTime: 0,
    onError: (err) =>
      adminToast(
        apiErrorMessage(
          err,
          t,
          'admin.company_verifications.kept.number_failed',
        ),
        'error',
      ),
  });
  const number = readNumber.data;

  const open = async (documentId: string, why: CompanyProofReason) => {
    const result = await openFileTab(() =>
      companyVerificationStaffApi.keptDocument(company.id, documentId, why),
    );
    if (result !== 'opened') {
      adminToast(t(`admin.company_verifications.document_${result}`), 'error');
    }
  };

  const fact = (label: string, value: string) => (
    <div>
      <dt className="text-xs text-white/60">{label}</dt>
      <dd className="break-words text-sm text-white">{value}</dd>
    </div>
  );

  return (
    <article
      className="w-72 max-w-full space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-4 sm:w-80"
      data-testid={`kept-company-${company.id}`}
    >
      <header>
        <h3 className="break-words text-base font-semibold text-white">
          {company.legalName}
        </h3>
        <p className="text-xs text-white/60">
          {company.username
            ? `@${company.username}`
            : t('admin.company_verifications.kept.account_gone')}
        </p>
      </header>
      <dl className="space-y-2">
        {fact(
          t('admin.company_verifications.kind'),
          t(`admin.company_verifications.kinds.${company.kind}`),
        )}
        {fact(
          t('admin.company_verifications.country'),
          countryName(country, i18n.language),
        )}
        {company.domain
          ? fact(t('admin.company_verifications.domain'), company.domain)
          : null}
        {company.decidedAt
          ? fact(
              t('admin.company_verifications.kept.approved_on'),
              day(company.decidedAt),
            )
          : null}
        {company.endedAt
          ? fact(
              t('admin.company_verifications.kept.ended_on'),
              day(company.endedAt),
            )
          : null}
        {company.deletedFrom
          ? fact(
              t('admin.company_verifications.kept.deleted_from'),
              day(company.deletedFrom),
            )
          : null}
        {number
          ? fact(
              t(
                isEuCountry(country)
                  ? 'admin.company_verifications.tax_id'
                  : 'admin.company_verifications.registration_number',
              ),
              number.taxId ??
                number.registrationNumber ??
                t('admin.company_verifications.number_none'),
            )
          : null}
      </dl>
      <Select
        label={t('admin.company_verifications.kept.reason')}
        value={reason}
        onChange={(e) => setReason(e.target.value as CompanyProofReason | '')}
      >
        <option value="">
          {t('admin.company_verifications.kept.reason_choose')}
        </option>
        {COMPANY_PROOF_REASONS.map((r) => (
          <option key={r} value={r}>
            {t(`admin.company_verifications.kept.reasons.${r}`)}
          </option>
        ))}
      </Select>
      <div className="mx-auto grid w-56 max-w-full grid-cols-1 gap-3">
        {number ? null : (
          <Button
            type="button"
            variant="secondary"
            className="w-full"
            disabled={!reason}
            isLoading={readNumber.isPending}
            onClick={() => reason && readNumber.mutate(reason)}
          >
            {t('admin.company_verifications.kept.show_number')}
          </Button>
        )}
        {company.documents.map((doc, index) => (
          <Button
            key={doc.id}
            type="button"
            variant="secondary"
            className="w-full"
            disabled={!reason}
            onClick={() => reason && void open(doc.id, reason)}
          >
            <FileText size={14} aria-hidden />
            {t('admin.company_verifications.kept.document', {
              number: index + 1,
            })}
          </Button>
        ))}
      </div>
      <p className="text-xs text-white/60">
        {t(
          company.documents.length
            ? 'admin.company_verifications.kept.recorded'
            : 'admin.company_verifications.kept.no_documents',
        )}
      </p>
    </article>
  );
}
