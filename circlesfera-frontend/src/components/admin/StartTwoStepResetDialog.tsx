import {
  isEnoughForSecondStepReset,
  SECOND_STEP_RESET_CHECKS,
  SECOND_STEP_RESET_MIN_CHECKS,
  type SecondStepResetCheck,
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StartTwoStepReset } from '../../services/admin.service';
import { Button } from '../ui';
import { BUTTON_PAIR, FIELD_COLUMN } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Textarea } from '../ui/Textarea';

interface Props {
  email: string;
  saving: boolean;
  onClose: () => void;
  onStart: (checked: StartTwoStepReset) => void;
}

// What staff checked with whoever says they lost the second step. It takes
// nothing off: the person has to confirm it from their email.
export function StartTwoStepResetDialog({
  email,
  saving,
  onClose,
  onStart,
}: Props) {
  const { t } = useTranslation();
  const [checks, setChecks] = useState<SecondStepResetCheck[]>([]);
  const [note, setNote] = useState('');
  const written = note.trim();

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t('admin.two_step_reset.start_title')}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          onStart({ checks, note: written });
        }}
      >
        <p className="mx-auto max-w-80 text-pretty text-center text-sm text-white/80">
          {t('admin.two_step_reset.start_text', { email })}
        </p>
        <div className={FIELD_COLUMN}>
          <fieldset>
            <legend className="mb-1 px-0.5 text-xs font-bold text-white/60">
              {t('admin.two_step_reset.checks', {
                min: SECOND_STEP_RESET_MIN_CHECKS,
              })}
            </legend>
            {SECOND_STEP_RESET_CHECKS.map((check) => (
              <label
                key={check}
                className="flex min-h-11 items-center gap-3 text-sm text-white"
              >
                <input
                  type="checkbox"
                  checked={checks.includes(check)}
                  onChange={(event) =>
                    setChecks((before) =>
                      event.target.checked
                        ? [...before, check]
                        : before.filter((each) => each !== check),
                    )
                  }
                  className="h-5 w-5 shrink-0 accent-brand-primary"
                />
                {t(`admin.two_step_reset.check.${check}`)}
              </label>
            ))}
          </fieldset>
          <Textarea
            label={t('admin.two_step_reset.note')}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('admin.two_step_reset.note_placeholder')}
            maxLength={STAFF_NOTE_MAX_LENGTH}
            rows={3}
          />
          <p className="text-xs text-white/60">
            {t('admin.two_step_reset.no_documents')}
          </p>
        </div>
        <div className={BUTTON_PAIR}>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('admin.shared.cancel')}
          </Button>
          <Button
            type="submit"
            isLoading={saving}
            disabled={
              saving ||
              !isEnoughForSecondStepReset(checks) ||
              written.length < STAFF_NOTE_MIN_LENGTH
            }
          >
            {t('admin.two_step_reset.start_confirm')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
