import {
  AD_REJECTION_REASON_MAX_LENGTH,
  AD_REJECTION_REASON_MIN_LENGTH,
  type AdRejectionRule,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';

interface Props<Rule extends AdRejectionRule> {
  isOpen: boolean;
  title: string;
  // What the rejection does.
  hint: string;
  rules: readonly Rule[];
  deciding: boolean;
  onClose: () => void;
  onReject: (rule: Rule, reason: string) => void;
}

// Why staff reject an ad or a promotion: the rule it breaks, from a list, and
// the facts. The advertiser reads both.
export function RejectDialog<Rule extends AdRejectionRule>({
  isOpen,
  title,
  hint,
  rules,
  deciding,
  onClose,
  onReject,
}: Props<Rule>) {
  const { t } = useTranslation();
  // No rule is chosen beforehand, so none is sent by mistake.
  const [rule, setRule] = useState<Rule | ''>('');
  const [reason, setReason] = useState('');
  const facts = reason.trim();

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title}>
      <div className="space-y-4">
        <p className="text-sm text-white/70">{hint}</p>
        {/* Both boxes the same width, short of the edges of the dialog. */}
        <div className="w-64 max-w-full space-y-4 sm:w-80">
          <Select
            label={t('admin.reject.rule')}
            value={rule}
            onChange={(e) => setRule(e.target.value as Rule | '')}
          >
            <option value="">{t('admin.reject.rule_choose')}</option>
            {rules.map((key: AdRejectionRule) => (
              <option key={key} value={key}>
                {t(`admin.ad_rules.${key}`)}
              </option>
            ))}
          </Select>
          <Textarea
            label={t('admin.reject.reason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('admin.reject.reason_placeholder')}
            maxLength={AD_REJECTION_REASON_MAX_LENGTH}
            rows={4}
          />
        </div>
        <div className={BUTTON_PAIR}>
          <Button variant="secondary" className="min-h-11" onClick={onClose}>
            {t('admin.shared.cancel')}
          </Button>
          <Button
            variant="danger"
            className="min-h-11"
            isLoading={deciding}
            disabled={!rule || facts.length < AD_REJECTION_REASON_MIN_LENGTH}
            onClick={() => rule && onReject(rule, facts)}
          >
            {t('admin.reject.confirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
