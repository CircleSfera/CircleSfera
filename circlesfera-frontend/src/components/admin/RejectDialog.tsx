import {
  AD_REJECTION_REASON_MAX_LENGTH,
  AD_REJECTION_REASON_MIN_LENGTH,
  type AdRejectionRule,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { BUTTON_PAIR, FIELD_COLUMN } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';

interface Props<Rule extends string> {
  isOpen: boolean;
  title: string;
  // What the rejection does.
  hint: string;
  rules: readonly Rule[];
  // The words of each; those of a rejection unless others are given.
  ruleLabel?: (rule: Rule) => string;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  confirmLabel?: string;
  deciding: boolean;
  onClose: () => void;
  onReject: (rule: Rule, reason: string) => void;
}

// Why staff reject an ad or a promotion, or withdraw the access to
// advertising: the reason, from a list, and the facts. The advertiser reads
// both.
export function RejectDialog<Rule extends string>({
  isOpen,
  title,
  hint,
  rules,
  ruleLabel,
  reasonLabel,
  reasonPlaceholder,
  confirmLabel,
  deciding,
  onClose,
  onReject,
}: Props<Rule>) {
  const { t } = useTranslation();
  const labelOf =
    ruleLabel ??
    ((key: Rule) => t(`ad_labels.rules.${key as AdRejectionRule}`));
  // No rule is chosen beforehand, so none is sent by mistake.
  const [rule, setRule] = useState<Rule | ''>('');
  const [reason, setReason] = useState('');
  const facts = reason.trim();

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title}>
      <div className="space-y-4">
        <p className="text-center text-sm text-white/80">{hint}</p>
        <div className={FIELD_COLUMN}>
          <Select
            label={reasonLabel ?? t('admin.reject.rule')}
            value={rule}
            onChange={(e) => setRule(e.target.value as Rule | '')}
          >
            <option value="">{t('admin.reject.rule_choose')}</option>
            {rules.map((key) => (
              <option key={key} value={key}>
                {labelOf(key)}
              </option>
            ))}
          </Select>
          <Textarea
            label={t('admin.reject.reason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              reasonPlaceholder ??
              // Nothing in the ad is wrong when it is the age of whoever paid.
              t(
                rule === 'BUYER_UNDER_18'
                  ? 'admin.reject.reason_placeholder_age'
                  : 'admin.reject.reason_placeholder',
              )
            }
            maxLength={AD_REJECTION_REASON_MAX_LENGTH}
            rows={4}
          />
        </div>
        <div className={BUTTON_PAIR}>
          <Button variant="secondary" onClick={onClose}>
            {t('admin.shared.cancel')}
          </Button>
          <Button
            variant="danger"
            isLoading={deciding}
            disabled={!rule || facts.length < AD_REJECTION_REASON_MIN_LENGTH}
            onClick={() => rule && onReject(rule, facts)}
          >
            {confirmLabel ?? t('admin.reject.confirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
