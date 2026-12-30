import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '../ui';
import { BUTTON_PAIR, FIELD_COLUMN } from '../ui/buttonWidth';

export type SecondStepCode = { code: string } | { recoveryCode: string };

/**
 * Asks for a current code of the authenticator app and, where `onRecoveryCode`
 * takes it, for a recovery code instead, for whoever no longer has the app.
 */
export function TwoFactorCodeForm({
  submitLabel,
  variant = 'primary',
  isPending,
  onCode,
  onRecoveryCode,
  onCancel,
}: {
  submitLabel: string;
  variant?: 'primary' | 'danger';
  isPending: boolean;
  onCode: (code: string) => void;
  onRecoveryCode?: (recoveryCode: string) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [byRecovery, setByRecovery] = useState(false);
  const ready = byRecovery ? value.trim() !== '' : value.length === 6;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || isPending) return;
    if (byRecovery) onRecoveryCode?.(value);
    else onCode(value);
  };

  const submit = (
    <Button
      type="submit"
      variant={variant}
      className={onCancel ? undefined : 'button-alone'}
      isLoading={isPending}
      disabled={!ready}
    >
      {submitLabel}
    </Button>
  );

  return (
    <form onSubmit={onSubmit} className={FIELD_COLUMN}>
      {byRecovery ? (
        <Input
          key="recovery"
          label={t('settings.security.2fa.recovery.code_label')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={64}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="xxxxx-xxxxx"
          className="text-center font-mono text-base"
        />
      ) : (
        <Input
          key="app"
          label={t('settings.security.2fa.code_label')}
          value={value}
          onChange={(e) =>
            setValue(e.target.value.replace(/\D/g, '').slice(0, 6))
          }
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          className="text-center font-mono text-base tracking-[0.5em]"
        />
      )}
      {onCancel ? (
        <div className={BUTTON_PAIR}>
          <Button
            type="button"
            variant="ghost"
            disabled={isPending}
            onClick={onCancel}
          >
            {t('common.cancel')}
          </Button>
          {submit}
        </div>
      ) : (
        submit
      )}
      {onRecoveryCode ? (
        <Button
          type="button"
          variant="ghost"
          className="button-alone"
          disabled={isPending}
          onClick={() => {
            setByRecovery((before) => !before);
            setValue('');
          }}
        >
          {t(
            byRecovery
              ? 'settings.security.2fa.recovery.use_app'
              : 'settings.security.2fa.recovery.use',
          )}
        </Button>
      ) : null}
    </form>
  );
}
