import { Fingerprint } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Input } from '../ui';
import { BUTTON_PAIR, BUTTON_ROW, FIELD_COLUMN } from '../ui/buttonWidth';

const TEXTS = {
  addPasskey: {
    title: 'settings.passkey_settings.proof.add_title',
    text: 'settings.passkey_settings.proof.add_text',
    confirm: 'settings.passkey_settings.proof.add_confirm',
  },
  removePasskey: {
    title: 'settings.passkey_settings.proof.remove_title',
    text: 'settings.passkey_settings.proof.remove_text',
    confirm: 'settings.passkey_settings.proof.remove_confirm',
  },
  twoStep: {
    title: 'settings.security.2fa.proof.title',
    text: 'settings.security.2fa.proof.text',
    confirm: 'settings.security.2fa.proof.confirm',
  },
} as const;

/** The changes that ask who is there. */
export type ProvenChange = keyof typeof TEXTS;

interface SignInProofDialogProps {
  /** What is confirmed; nothing while the dialog is closed. */
  change: ProvenChange | null;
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
 * Asks who is there before a passkey is added or removed, or the second step
 * is set up: an open session is not enough. The password or a passkey they
 * already have says it.
 */
export function SignInProofDialog({
  change,
  onCreate,
  onClose,
  ...form
}: SignInProofDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      isOpen={change !== null}
      onClose={onClose}
      title={change && t(TEXTS[change].title)}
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
}: Omit<SignInProofDialogProps, 'change' | 'onCreate'> & {
  change: ProvenChange;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [isEmpty, setIsEmpty] = useState(false);
  // What was said of a password that has been changed since: it is not said of
  // the new one until it is tried.
  const [pastError, setPastError] = useState<string | null>(null);
  const alert = isEmpty
    ? t('settings.signIns.current_password_required')
    : error !== pastError && error;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setPastError(null);
    setIsEmpty(!password);
    if (password) onPassword(password);
  };

  return (
    <form onSubmit={onSubmit} className={`py-4 ${FIELD_COLUMN}`} noValidate>
      <p className="text-sm leading-relaxed text-white/80">
        {t(TEXTS[change].text)}
      </p>
      <Input
        type="password"
        label={t('settings.signIns.current_password')}
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          setIsEmpty(false);
          setPastError(error);
        }}
        // What is refused is always what is written.
        readOnly={isPending}
        autoComplete="current-password"
        maxLength={128}
        required
      />
      {alert && (
        <p role="alert" className="text-sm text-brand-secondary">
          {alert}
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
          variant={change === 'removePasskey' ? 'danger' : 'primary'}
          isLoading={isPending}
        >
          {t(TEXTS[change].confirm)}
        </Button>
      </div>
      {onPasskey && (
        <div className={BUTTON_ROW}>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setIsEmpty(false);
              setPastError(null);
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
