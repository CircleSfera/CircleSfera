import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CREATE_FULL_SCREEN } from './createStyles';

/** How far the sharing of what was made is. */
export type ShareStep =
  | { kind: 'preparing' }
  /** `sent` goes from 0 to 1. */
  | { kind: 'uploading'; sent: number }
  | { kind: 'publishing' };

/**
 * While a post is shared: what is being done and, while it is sent, how much
 * of it has gone. It covers the screen it was shared from, whose controls
 * would change something already on its way.
 */
export default function ShareProgress({ step }: { step: ShareStep }) {
  const { t } = useTranslation();
  const region = useRef<HTMLDivElement>(null);
  // Where the keyboard was, to go back there if the sharing fails.
  const [before] = useState(() => document.activeElement);
  useEffect(() => {
    region.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [before]);
  const label = t(`createPost.sharing.${step.kind}`);
  const percent =
    step.kind === 'uploading' ? Math.floor(step.sent * 100) : null;
  // Empty before anything is sent, and full while the server takes it in.
  const filled = percent ?? (step.kind === 'publishing' ? 100 : 0);
  return (
    <div
      ref={region}
      tabIndex={-1}
      className={`${CREATE_FULL_SCREEN} outline-none flex flex-col items-center justify-center gap-4 px-6 text-center text-white`}
      data-testid="share-progress"
    >
      <p className="text-base font-semibold" role="status">
        {label}
      </p>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className={`h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-white/15 ${
          percent === null ? 'animate-pulse' : ''
        }`}
      >
        <div
          className="h-full rounded-full bg-linear-to-r from-brand-primary to-brand-blue transition-[width] duration-300"
          style={{ width: `${filled}%` }}
        />
      </div>
      <p
        className="min-h-5 text-sm tabular-nums text-white/80"
        aria-hidden="true"
      >
        {percent === null ? '' : `${percent} %`}
      </p>
      <p className="max-w-xs text-sm text-white/80">
        {t('createPost.sharing.hint')}
      </p>
    </div>
  );
}
