import type { ReactNode } from 'react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '../../ui';
import { BUTTON_PAIR } from '../../ui/buttonWidth';

/** A name, what it holds under it, and what it means. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (ids: { id: string; describedBy?: string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm text-white/80">
        {label}
      </label>
      {children({ id, describedBy: hint ? `${id}-hint` : undefined })}
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  );
}

/** The same for a choice of several buttons, which name themselves. */
export function Choice({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-white/80">{label}</p>
      {children}
      {hint ? <Hint>{hint}</Hint> : null}
    </div>
  );
}

// The rows of a list, before they come.
export function RowsLoading() {
  return (
    <div className="space-y-2" aria-busy>
      {['a', 'b', 'c'].map((id) => (
        <div key={id} className="h-18 rounded-xl bg-white/5 animate-pulse" />
      ))}
    </div>
  );
}

export function Hint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-white/60 leading-relaxed">
      {children}
    </p>
  );
}

/** The two answers at the end of a form. */
export function FormActions({
  onCancel,
  label,
  ready,
  isSaving,
}: {
  onCancel: () => void;
  label: string;
  ready: boolean;
  isSaving: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={BUTTON_PAIR}>
      <Button type="button" variant="ghost" onClick={onCancel}>
        {t('creator.campaigns.cancel')}
      </Button>
      <Button type="submit" disabled={!ready} isLoading={isSaving}>
        {label}
      </Button>
    </div>
  );
}

/** Asks before what cannot be undone. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  isBusy,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  isBusy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog isOpen onClose={onClose} title={title} maxWidth="sm">
      <div className="space-y-5">
        <p className="text-sm text-white/80 leading-relaxed">{message}</p>
        <div className={BUTTON_PAIR}>
          <Button variant="ghost" onClick={onClose}>
            {t('creator.campaigns.go_back')}
          </Button>
          <Button variant="danger" onClick={onConfirm} isLoading={isBusy}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
