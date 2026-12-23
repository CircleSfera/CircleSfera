import {
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { BUTTON_PAIR, FIELD_COLUMN } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Textarea } from '../ui/Textarea';

interface Props {
  saving: boolean;
  onClose: () => void;
  onSettle: (note: string) => void;
}

// What was agreed with someone whose bank took an advertising payment back:
// from then on they may buy again.
export function SettleDisputeDialog({ saving, onClose, onSettle }: Props) {
  const { t } = useTranslation();
  const [note, setNote] = useState('');
  const agreed = note.trim();

  return (
    <Dialog isOpen onClose={onClose} title={t('admin.disputes.settle_title')}>
      <div className="space-y-4">
        <p className="text-center text-sm text-white/80">
          {t('admin.disputes.settle_hint')}
        </p>
        <div className={FIELD_COLUMN}>
          <Textarea
            label={t('admin.disputes.settle_note')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('admin.disputes.settle_placeholder')}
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
            disabled={agreed.length < STAFF_NOTE_MIN_LENGTH}
            onClick={() => onSettle(agreed)}
          >
            {t('admin.disputes.settle_confirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
