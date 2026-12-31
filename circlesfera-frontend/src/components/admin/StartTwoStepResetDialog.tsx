import {
  SECOND_STEP_RESET_STAFF_CHECKS,
  type SecondStepResetStaffCheck,
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StartTwoStepReset } from '../../services/admin.service';
import { Button } from '../ui';
import { BUTTON_PAIR, FIELD_COLUMN } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Textarea } from '../ui/Textarea';

interface Props {
  email: string;
  /** How many the sign-in has: with none, nothing is said of them. */
  passkeys: number;
  /** Somebody objected before: this one is not stopped from the settings. */
  isObjected: boolean;
  saving: boolean;
  onClose: () => void;
  onStart: (checked: StartTwoStepReset) => void;
}

// What staff checked with whoever says they lost the second step. The date of
// birth is typed as the person gave it and compared by the server: the one of
// the account is not shown to staff. It takes nothing off: the person has to
// confirm it from their email.
export function StartTwoStepResetDialog({
  email,
  passkeys,
  isObjected,
  saving,
  onClose,
  onStart,
}: Props) {
  const { t } = useTranslation();
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [checks, setChecks] = useState<SecondStepResetStaffCheck[]>([]);
  const [note, setNote] = useState('');
  const [removesPasskeys, setRemovesPasskeys] = useState(false);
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
          onStart({
            dateOfBirth,
            checks,
            note: written,
            ...(removesPasskeys && { removesPasskeys }),
          });
        }}
      >
        <p className="mx-auto max-w-80 text-pretty text-center text-sm text-white/80">
          {t('admin.two_step_reset.start_text', { email })}
        </p>
        <div className={FIELD_COLUMN}>
          <Input
            type="date"
            label={t('admin.two_step_reset.date_of_birth')}
            value={dateOfBirth}
            onChange={(event) => setDateOfBirth(event.target.value)}
            autoComplete="off"
            required
          />
          <fieldset>
            <legend className="mb-1 px-0.5 text-xs font-bold text-white/60">
              {t('admin.two_step_reset.checks')}
            </legend>
            {SECOND_STEP_RESET_STAFF_CHECKS.map((check) => (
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
          {passkeys > 0 && (
            <div>
              <label className="flex min-h-11 items-center gap-3 text-sm text-white">
                <input
                  type="checkbox"
                  checked={removesPasskeys}
                  onChange={(event) => setRemovesPasskeys(event.target.checked)}
                  aria-describedby={
                    isObjected ? undefined : 'remove-passkeys-hint'
                  }
                  className="h-5 w-5 shrink-0 accent-brand-primary"
                />
                {t('admin.two_step_reset.remove_passkeys', { count: passkeys })}
              </label>
              {!isObjected && (
                <p
                  id="remove-passkeys-hint"
                  className="mt-1 pl-8 text-xs text-white/60"
                >
                  {t('admin.two_step_reset.remove_passkeys_hint')}
                </p>
              )}
            </div>
          )}
          <Textarea
            label={t('admin.two_step_reset.note')}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('admin.two_step_reset.note_placeholder')}
            maxLength={STAFF_NOTE_MAX_LENGTH}
            rows={3}
          />
          <p className="text-xs text-white/60">
            {t('admin.two_step_reset.note_hint')}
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
              !dateOfBirth ||
              checks.length === 0 ||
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
