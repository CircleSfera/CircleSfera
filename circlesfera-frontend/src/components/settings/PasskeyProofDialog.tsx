import { Fingerprint } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Input } from '../ui';
import { BUTTON_PAIR, BUTTON_ROW, FIELD_COLUMN } from '../ui/buttonWidth';

interface PasskeyProofDialogProps {
  /** What is confirmed; nothing while the dialog is closed. */
  change: 'add' | 'remove' | null;
  isPending: boolean;
  /** Why the last try did not go through. */
  error: string | null;
  onPassword: (currentPassword: string) => void;
  /** To confirm with a passkey in the place of the password, if there is one. */
  onPasskey?: () => void;
  /** To create the new passkey, once it is known who the person is. */
  onCreate?: () => void;
  onClose: () => void;
}

/**
 * Asks who is there before a passkey is added or removed: an open session is
 * not enough for either. The password or a passkey they already have says it.
 */
export function PasskeyProofDialog({
  change,
  onCreate,
  onClose,
  ...form
}: PasskeyProofDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      isOpen={change !== null}
      onClose={onClose}
      title={change && t(`settings.passkey_settings.proof.${change}_title`)}
      maxWidth="sm"
    >
      {/* Mounted for each change: a password typed is not kept for the next. */}
      {change && !onCreate && (
        <ProofForm change={change} onClose={onClose} {...form} />
      )}
      {onCreate && <CreateStep onCreate={onCreate} onClose={onClose} />}
    </Dialog>
  );
}

function CreateStep({
  onCreate,
  onClose,
}: {
  onCreate: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={`py-4 ${FIELD_COLUMN}`}>
      <p role="status" className="text-sm leading-relaxed text-white/80">
        {t('settings.passkey_settings.proof.create_text')}
      </p>
      <div className={BUTTON_PAIR}>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          variant="primary"
          onClick={onCreate}
          // The button that had the focus is gone: this is the next one.
          autoFocus
        >
          {t('settings.passkey_settings.proof.create_confirm')}
        </Button>
      </div>
    </div>
  );
}

function ProofForm({
  change,
  isPending,
  error,
  onPassword,
  onPasskey,
  onClose,
}: Omit<PasskeyProofDialogProps, 'change' | 'onCreate'> & {
  change: 'add' | 'remove';
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [isEmpty, setIsEmpty] = useState(false);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setIsEmpty(!password);
    if (password) onPassword(password);
  };

  return (
    <form onSubmit={onSubmit} className={`py-4 ${FIELD_COLUMN}`} noValidate>
      <p className="text-sm leading-relaxed text-white/80">
        {t(`settings.passkey_settings.proof.${change}_text`)}
      </p>
      <Input
        type="password"
        label={t('settings.signIns.current_password')}
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          setIsEmpty(false);
        }}
        autoComplete="current-password"
        maxLength={128}
        required
      />
      {(isEmpty || error) && (
        <p role="alert" className="text-sm text-brand-secondary">
          {isEmpty ? t('settings.signIns.current_password_required') : error}
        </p>
      )}
      <div className={BUTTON_PAIR}>
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          disabled={isPending}
        >
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          variant={change === 'remove' ? 'danger' : 'primary'}
          isLoading={isPending}
        >
          {t(`settings.passkey_settings.proof.${change}_confirm`)}
        </Button>
      </div>
      {onPasskey && (
        <div className={BUTTON_ROW}>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setIsEmpty(false);
              onPasskey();
            }}
            disabled={isPending}
          >
            <Fingerprint size={16} aria-hidden />
            {t('settings.passkey_settings.proof.use_passkey')}
          </Button>
        </div>
      )}
    </form>
  );
}
