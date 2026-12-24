import { useTranslation } from 'react-i18next';

/** What a person who asked for a blur sees over sensitive content. */
export const SENSITIVE_BLUR = 'blur-xl brightness-75 select-none';

/** Says that the content under it is sensitive; pressing on it shows it. */
export default function SensitiveCover({ onReveal }: { onReveal: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onReveal}
      className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/40 z-10"
    >
      <span className="text-xs font-bold uppercase tracking-wide text-white/90 px-3 py-2 rounded-lg bg-black/50 border border-white/10">
        {t('post.media.sensitive')}
      </span>
      <span className="text-xs font-semibold text-white/80">
        {t('post.media.sensitive_reveal')}
      </span>
    </button>
  );
}
