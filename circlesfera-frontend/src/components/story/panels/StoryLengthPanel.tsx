import { STORY_HOURS, STORY_LENGTHS_HOURS } from '@circlesfera/shared';
import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StoryPlusOptions } from '../storyShare.types';

/**
 * How long the story is shown: a day, or longer with Stories Plus. Without
 * it the longer one is shown closed, with the plans it comes with.
 */
export default function StoryLengthPanel({ plus }: { plus: StoryPlusOptions }) {
  const { t } = useTranslation();

  return (
    <fieldset className="flex flex-col items-center gap-3 px-3 py-1 text-center">
      <legend className="mx-auto mb-3 text-sm font-semibold text-white">
        {t('createPost.storyComposer.length_title')}
      </legend>
      <div className="flex justify-center gap-2">
        {STORY_LENGTHS_HOURS.map((hours) => {
          const locked = hours > STORY_HOURS && !plus.has;
          const chosen = plus.hours === hours;
          return (
            <button
              key={hours}
              type="button"
              onClick={() => plus.onHoursChange(hours)}
              disabled={locked}
              aria-pressed={chosen}
              className={`inline-flex min-h-12 items-center justify-center gap-1.5 rounded-full border px-5 text-sm font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/60 disabled:cursor-not-allowed disabled:opacity-50 ${
                chosen
                  ? 'border-white bg-white text-black'
                  : 'border-white/15 bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              {t('createPost.storyComposer.length_hours', { hours })}
              {locked ? <Lock size={14} aria-hidden /> : null}
            </button>
          );
        })}
      </div>
      {plus.known && !plus.has ? (
        <p className="max-w-xs text-balance text-xs text-white/60">
          {t('createPost.storyComposer.plus_note')}
        </p>
      ) : null}
    </fieldset>
  );
}
