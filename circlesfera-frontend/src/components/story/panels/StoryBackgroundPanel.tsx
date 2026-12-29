import { motion } from 'framer-motion';
import { Eye, Image as ImageIcon, Lock, SunDim } from 'lucide-react';
import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CREATE_THUMB, createThumbRatio } from '../../create-post/createStyles';
import { Button } from '../../ui';
import SliderControl from '../SliderControl';
import { GRADIENTS, PLUS_BACKGROUNDS } from '../storyComposer.constants';
import type { StoryPlusOptions } from '../storyShare.types';

export interface StoryBackgroundPanelProps {
  bgStyle: string;
  backgroundUrl: string | null;
  /** A video keeps its own look: no blur or darkening on it. */
  backgroundIsVideo?: boolean;
  bgBlur: number;
  bgDarken: number;
  onUploadBackground: (e: MouseEvent<HTMLButtonElement>) => void;
  onSelectGradient: (grad: string) => void;
  onBgBlurChange: (blur: number) => void;
  onBgDarkenChange: (darken: number) => void;
  /** The backgrounds that come with a plan, for a story only. */
  plus?: StoryPlusOptions;
}

export default function StoryBackgroundPanel({
  bgStyle,
  backgroundUrl,
  backgroundIsVideo = false,
  bgBlur,
  bgDarken,
  onUploadBackground,
  onSelectGradient,
  onBgBlurChange,
  onBgDarkenChange,
  plus,
}: StoryBackgroundPanelProps) {
  const { t } = useTranslation();

  const option = (style: string, label: string, locked = false) => (
    <button
      type="button"
      key={style}
      onClick={() => onSelectGradient(style)}
      disabled={locked}
      className={`relative ${CREATE_THUMB} transition-all duration-200 ${
        bgStyle === style
          ? 'border-white scale-[1.03] shadow-lg shadow-black/40'
          : 'border-white/10 enabled:hover:border-white/25 opacity-85 enabled:hover:opacity-100'
      } disabled:cursor-not-allowed`}
      style={{
        aspectRatio: createThumbRatio('STORY'),
        ...(style.startsWith('linear-gradient') ||
        style.startsWith('radial-gradient')
          ? { backgroundImage: style }
          : { backgroundColor: style }),
      }}
      aria-label={label}
      aria-pressed={bgStyle === style}
    >
      {locked ? (
        <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
          <Lock size={16} aria-hidden />
        </span>
      ) : null}
    </button>
  );

  return (
    <motion.div
      key="background-tab"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16 }}
      transition={{ duration: 0.25 }}
      className="px-3 space-y-3.5"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-bold text-white/60 ">
          {t('createPost.storyComposer.backgrounds')}
        </span>
        <Button variant="secondary" type="button" onClick={onUploadBackground}>
          <ImageIcon size={14} /> {t('createPost.storyComposer.upload')}
        </Button>
      </div>
      <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
        {GRADIENTS.map((style, index) =>
          option(
            style,
            t('createPost.storyComposer.background_option', {
              number: index + 1,
            }),
          ),
        )}
      </div>
      {plus ? (
        <div className="space-y-2" data-testid="plus-backgrounds">
          <span className="block text-xs font-bold text-white/60">
            {t('createPost.storyComposer.plus_title')}
          </span>
          <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
            {PLUS_BACKGROUNDS.map((style, index) =>
              option(
                style,
                t('createPost.storyComposer.plus_background', {
                  number: index + 1,
                }),
                !plus.has,
              ),
            )}
          </div>
          {plus.known && !plus.has ? (
            <p className="text-xs text-white/60">
              {t('createPost.storyComposer.plus_note')}
            </p>
          ) : null}
        </div>
      ) : null}
      {backgroundUrl && !backgroundIsVideo && (
        <div className="space-y-0 rounded-2xl border border-white/8 bg-white/3 px-3 py-1">
          <SliderControl
            icon={SunDim}
            label={t('createPost.storyComposer.blur')}
            value={bgBlur}
            min={0}
            max={20}
            step={0.5}
            unit="px"
            onChange={onBgBlurChange}
            onDoubleClick={() => onBgBlurChange(0)}
          />
          <SliderControl
            icon={Eye}
            label={t('createPost.storyComposer.darken')}
            value={bgDarken}
            min={0}
            max={80}
            step={1}
            unit="%"
            onChange={onBgDarkenChange}
            onDoubleClick={() => onBgDarkenChange(0)}
          />
        </div>
      )}
    </motion.div>
  );
}
