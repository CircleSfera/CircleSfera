import {
  HAND_REFUND_WAYS,
  type HandRefundWay,
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AdminHandRefund,
  SettleRefund,
} from '../../services/admin.service';
import { formatCents, parseCents } from '../../utils/money';
import { Button } from '../ui';
import { BUTTON_PAIR, FIELD_COLUMN } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';

interface Props {
  refund: AdminHandRefund;
  saving: boolean;
  onClose: () => void;
  onSettle: (settled: SettleRefund) => void;
}

// How staff gave back what a refund could not: the way, the amount and what
// proves it. It moves no money.
export function SettleRefundDialog({
  refund,
  saving,
  onClose,
  onSettle,
}: Props) {
  const { t, i18n } = useTranslation();
  // No way is chosen beforehand, so none is sent by mistake.
  const [way, setWay] = useState<HandRefundWay | ''>('');
  // When the bank took back a part, how much is left staff work out.
  const isKnown = refund.reason !== 'DISPUTED_IN_PART';
  const [amount, setAmount] = useState(
    isKnown
      ? (refund.amountCents / 100).toLocaleString(i18n.language, {
          minimumFractionDigits: 2,
          useGrouping: false,
        })
      : '',
  );
  const [note, setNote] = useState('');
  const [openedWith] = useState(refund.amountCents);

  const owed = formatCents(refund.amountCents, i18n.language, refund.currency);
  const amountCents = parseCents(amount);
  const isAmountRight =
    amountCents !== null &&
    amountCents > 0 &&
    amountCents <= refund.amountCents;
  const hasAmount = way !== '' && way !== 'NOTHING_OWED';
  const proof = note.trim();
  // Nothing is sent when nothing is left, or when a dispute stopped it.
  const ways = HAND_REFUND_WAYS.filter(
    (key) =>
      key === 'NOTHING_OWED' ||
      (refund.amountCents > 0 && refund.reason !== 'WAITING_BANK'),
  );

  const settle = () => {
    if (!way) return;
    onSettle({
      way,
      note: proof,
      owedCents: refund.amountCents,
      ...(hasAmount && amountCents !== null && { amountCents }),
    });
  };

  return (
    <Dialog isOpen onClose={onClose} title={t('admin.refunds.settle_title')}>
      <div className="space-y-4">
        <p className="text-center text-sm text-white/80">
          {t('admin.refunds.settle_hint', { amount: owed })}
        </p>
        {refund.amountCents !== openedWith && (
          <p role="alert" className="text-center text-sm text-amber-300">
            {t('admin.refunds.changed', { amount: owed })}
          </p>
        )}
        <div className={FIELD_COLUMN}>
          <Select
            label={t('admin.refunds.way')}
            value={way}
            onChange={(e) => setWay(e.target.value as HandRefundWay | '')}
          >
            <option value="">{t('admin.refunds.way_choose')}</option>
            {ways.map((key) => (
              <option key={key} value={key}>
                {t(`admin.refunds.ways.${key}`)}
              </option>
            ))}
          </Select>
          {hasAmount && (
            <Input
              label={t('admin.refunds.amount')}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              error={
                isAmountRight || !amount
                  ? undefined
                  : t('admin.refunds.amount_wrong', { amount: owed })
              }
            />
          )}
          <Textarea
            label={t('admin.refunds.note')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('admin.refunds.note_placeholder')}
            maxLength={STAFF_NOTE_MAX_LENGTH}
            rows={4}
          />
        </div>
        <div className={BUTTON_PAIR}>
          <Button variant="secondary" onClick={onClose}>
            {t('admin.shared.cancel')}
          </Button>
          <Button
            isLoading={saving}
            disabled={
              !way ||
              (hasAmount && !isAmountRight) ||
              proof.length < STAFF_NOTE_MIN_LENGTH
            }
            onClick={settle}
          >
            {t('admin.refunds.settle_confirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
