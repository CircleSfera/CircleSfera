import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { stepOffBackGuard, useBackGuard } from '../../hooks/useBackGuard';
import { useLeaveGuard, useUnloadGuard } from '../../hooks/useLeaveGuard';
import { isNativeApp } from '../../services/mediaGrants';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';

/**
 * The recovery codes just made, the only time they can be read: the person
 * copies them or, on the web, keeps them in a file, and says so to go on.
 * Leaving in any other way, by a link, back or closing the page, asks first.
 */
export function RecoveryCodesOnce({
  codes,
  onSaved,
}: {
  codes: string[];
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // The way out the person took, while the question about it is open.
  const [leave, setLeave] = useState<(() => void) | null>(null);
  // Once told to leave, the browser does not ask again in its own words: a
  // way out such as logging out loads the page anew.
  const [leaving, setLeaving] = useState(false);

  useLeaveGuard(true, (go) => setLeave(() => go));
  useUnloadGuard(!leaving);
  // Back again while the question is open closes the question.
  useBackGuard(() => setLeave(leave ? null : () => () => navigate(-1)));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      toast.success(t('settings.security.2fa.recovery.copied'));
    } catch {
      toast.error(t('settings.security.2fa.recovery.copy_error'));
    }
  };

  const download = () => {
    const url = URL.createObjectURL(
      new Blob(
        [
          `${t('settings.security.2fa.recovery.file_title')}\n\n${codes.join('\n')}\n`,
        ],
        { type: 'text/plain' },
      ),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = t('settings.security.2fa.recovery.file_name');
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section aria-labelledby="recovery-codes-once" className="space-y-4">
      <div className="space-y-1 text-center">
        <h4
          id="recovery-codes-once"
          className="text-base font-semibold text-white"
        >
          {t('settings.security.2fa.recovery.save_title')}
        </h4>
        <p className="mx-auto max-w-sm text-sm leading-relaxed text-white/80">
          {t('settings.security.2fa.recovery.save_text')}
        </p>
      </div>
      <ul className="mx-auto grid w-fit select-text grid-cols-2 gap-x-6 gap-y-2 font-mono text-base text-white">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      {isNativeApp() ? (
        <Button
          type="button"
          variant="secondary"
          className="button-alone"
          onClick={() => void copy()}
        >
          {t('settings.security.2fa.recovery.copy')}
        </Button>
      ) : (
        <div className={BUTTON_PAIR}>
          <Button type="button" variant="secondary" onClick={() => void copy()}>
            {t('settings.security.2fa.recovery.copy')}
          </Button>
          <Button type="button" variant="secondary" onClick={download}>
            {t('settings.security.2fa.recovery.download')}
          </Button>
        </div>
      )}
      <Button
        type="button"
        variant="primary"
        className="button-alone"
        onClick={onSaved}
      >
        {t('settings.security.2fa.recovery.saved')}
      </Button>
      <ConfirmModal
        isOpen={leave !== null}
        onClose={() => setLeave(null)}
        onConfirm={() => {
          setLeave(null);
          setLeaving(true);
          if (leave) void stepOffBackGuard().then(leave);
        }}
        title={t('settings.security.2fa.recovery.leave_title')}
        message={t('settings.security.2fa.recovery.leave_text')}
        confirmText={t('settings.security.2fa.recovery.leave')}
        cancelText={t('settings.security.2fa.recovery.stay')}
      />
    </section>
  );
}
