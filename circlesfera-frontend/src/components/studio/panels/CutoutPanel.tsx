import { Lock } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudioPro } from '../../../hooks/useStudioPro';
import { useStudioStore } from '../../../stores/studioStore';
import type { MediaClip } from '../../../types/studio';
import {
  loadCutoutModel,
  useCutoutModel,
} from '../../../utils/studioCutoutModel';
import { isOverlayClip } from '../../../utils/studioOverlay';
import { locateClip } from '../../../utils/studioTimeline';

const chip = (on: boolean) =>
  `inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold disabled:opacity-50 ${
    on
      ? 'bg-white text-black'
      : 'border border-white/10 bg-white/5 text-white hover:bg-white/10'
  }`;

/** The background of the chosen layer: kept, or taken out around a person. */
export default function CutoutPanel() {
  const { t } = useTranslation();
  const project = useStudioStore((s) => s.project);
  const selectedClipId = useStudioStore((s) => s.selectedClipId);
  const updateClip = useStudioStore((s) => s.updateClip);
  const { pro } = useStudioPro();
  const model = useCutoutModel((s) => s.state);
  const clip =
    project && selectedClipId
      ? locateClip(project, selectedClipId)?.clip
      : undefined;
  const offered =
    project &&
    clip &&
    (clip.type === 'video' || clip.type === 'image') &&
    isOverlayClip(project, clip.id);
  const on = Boolean(offered && (clip as MediaClip).cutout);

  useEffect(() => {
    // A failure shows below, with the way to try again.
    if (on) loadCutoutModel().catch(() => undefined);
  }, [on]);

  if (!offered) return null;
  const set = (cutout: true | undefined) =>
    updateClip(
      clip.id,
      // One way of losing the background at a time.
      (cutout
        ? { cutout, chroma: undefined }
        : { cutout }) as Partial<MediaClip>,
      { history: true },
    );

  return (
    <div className="flex flex-col items-start gap-4">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t('studio.cutout.legend')}</legend>
        <button
          type="button"
          aria-pressed={!on}
          onClick={() => set(undefined)}
          className={chip(!on)}
        >
          {t('studio.cutout.off')}
        </button>
        <button
          type="button"
          aria-pressed={on}
          disabled={!pro && !on}
          onClick={() => {
            if (pro) set(true);
          }}
          className={chip(on)}
        >
          {t('studio.cutout.person')}
          {!pro ? <Lock size={12} aria-hidden /> : null}
        </button>
      </fieldset>
      <p className="text-sm text-white/60">{t('studio.cutout.hint')}</p>
      {on && model === 'loading' ? (
        <p role="status" className="text-sm text-white/80">
          {t('studio.cutout.loading')}
        </p>
      ) : null}
      {on && model === 'failed' ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-sm text-white/80">{t('studio.cutout.failed')}</p>
          <button
            type="button"
            onClick={() => loadCutoutModel().catch(() => undefined)}
            className={chip(false)}
          >
            {t('common.try_again')}
          </button>
        </div>
      ) : null}
      {!pro ? (
        <p className="text-xs text-white/60" data-testid="cutout-pro-note">
          {t('studio.cutout.pro_note')}
        </p>
      ) : null}
    </div>
  );
}
