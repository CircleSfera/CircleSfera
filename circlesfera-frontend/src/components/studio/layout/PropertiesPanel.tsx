import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  FlipHorizontal,
  FlipVertical,
  Maximize2,
  Move,
  RotateCw,
  Sliders,
  Sparkles,
  Type as TypeIcon,
  Volume2,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudioStore } from '../../../stores/studioStore';
import type { MediaClip, TextClip } from '../../../types/studio';
import { clipAt } from '../../../utils/studioKeyframes';

export default function PropertiesPanel() {
  const { t } = useTranslation();
  const { project, selectedClipId, updateClip, beginHistoryTransaction } =
    useStudioStore();
  const [chosenTab, setTab] = useState<'transform' | 'style' | 'audio' | null>(
    null,
  );

  const playhead = useStudioStore((s) => s.playhead);
  const ownClip = project?.tracks
    .flatMap((tr) => tr.clips)
    .find((c) => c.id === selectedClipId);

  if (!ownClip) return null;
  // As it shows at the playhead, keyframes and all.
  const selectedClip = clipAt(ownClip, playhead - ownClip.startAt);

  const isText = selectedClip.type === 'text';
  const isMedia =
    selectedClip.type === 'video' || selectedClip.type === 'image';
  const isAudio = selectedClip.type === 'audio';

  // The tab is remembered between clips, but not every clip has every tab:
  // text and a still image have no sound, and sound has no look. A tab the
  // clip lacks would leave the panel empty, so it falls back to the first one.
  const hasStyleTab = isText || isMedia;
  const hasAudioTab = selectedClip.type === 'video' || isAudio;
  // A text opens on its words; anything else on how it is placed.
  const tab =
    chosenTab === null ||
    (chosenTab === 'style' && !hasStyleTab) ||
    (chosenTab === 'audio' && !hasAudioTab)
      ? isText
        ? 'style'
        : 'transform'
      : chosenTab;

  const transform = ('transform' in selectedClip && selectedClip.transform) || {
    scale: 1,
    rotation: 0,
    x: 0,
    y: 0,
  };

  const commitContinuous = () => beginHistoryTransaction();

  const handleTransformChange = (
    key: keyof typeof transform,
    value: number,
  ) => {
    updateClip(selectedClip.id, {
      transform: { ...transform, [key]: value },
    } as Partial<typeof selectedClip>);
  };

  const filters = [
    { key: 'normal', value: '' },
    { key: 'bw', value: 'grayscale(1) contrast(1.2)' },
    { key: 'sepia', value: 'sepia(0.8) contrast(1.1)' },
    { key: 'neon', value: 'hue-rotate(90deg) saturate(1.8)' },
    { key: 'drama', value: 'contrast(1.5) saturate(1.3)' },
    { key: 'invert', value: 'invert(0.9)' },
  ] as const;

  return (
    <div className="flex flex-col gap-3 overflow-y-auto no-scrollbar">
      <div className="flex items-center justify-between pb-2 border-b border-white/5">
        <div className="flex items-center gap-2">
          <Sliders size={16} className="text-brand-primary-text" />
          <span className="text-sm font-semibold text-white">
            {selectedClip.type === 'text'
              ? t('studio.tracks.text')
              : t(`studio.clip_types.${selectedClip.type}`)}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-around gap-1 bg-white/5 p-1 rounded-full border border-white/8">
        <button
          type="button"
          onClick={() => setTab('transform')}
          aria-pressed={tab === 'transform'}
          className={`flex-1 min-h-11 md:min-h-0 md:py-1.5 rounded-full text-xs font-semibold leading-tight transition-all flex items-center justify-center gap-1 ${
            tab === 'transform'
              ? 'bg-brand-primary text-white shadow-sm'
              : 'text-white/50 hover:text-white'
          }`}
        >
          <Move size={12} />
          <span>{t('studio.properties.tabs.transform')}</span>
        </button>

        {hasStyleTab && (
          <button
            type="button"
            onClick={() => setTab('style')}
            aria-pressed={tab === 'style'}
            className={`flex-1 min-h-11 md:min-h-0 md:py-1.5 rounded-full text-xs font-semibold leading-tight transition-all flex items-center justify-center gap-1 ${
              tab === 'style'
                ? 'bg-brand-primary text-white shadow-sm'
                : 'text-white/50 hover:text-white'
            }`}
          >
            {isText ? <TypeIcon size={12} /> : <Sparkles size={12} />}
            <span>
              {isText
                ? t('studio.properties.tabs.text')
                : t('studio.properties.tabs.filters')}
            </span>
          </button>
        )}

        {hasAudioTab && (
          <button
            type="button"
            onClick={() => setTab('audio')}
            aria-pressed={tab === 'audio'}
            className={`flex-1 min-h-11 md:min-h-0 md:py-1.5 rounded-full text-xs font-semibold leading-tight transition-all flex items-center justify-center gap-1 ${
              tab === 'audio'
                ? 'bg-brand-primary text-white shadow-sm'
                : 'text-white/50 hover:text-white'
            }`}
          >
            <Volume2 size={12} />
            <span>{t('studio.properties.tabs.audio')}</span>
          </button>
        )}
      </div>

      {tab === 'transform' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between text-xs text-white/70">
              <span className="flex items-center gap-1 font-medium">
                <Maximize2 size={13} className="text-brand-primary-text" />{' '}
                {t('studio.properties.scale')}
              </span>
              <span className="font-mono text-xs text-white/40">
                {Math.round(transform.scale * 100)}%
              </span>
            </div>
            <input
              type="range"
              aria-label={t('studio.properties.scale')}
              min="0.2"
              max="3"
              step="0.05"
              value={transform.scale}
              onPointerDown={commitContinuous}
              onChange={(e) =>
                handleTransformChange('scale', parseFloat(e.target.value))
              }
              className="w-full"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between text-xs text-white/70">
              <span className="flex items-center gap-1 font-medium">
                <RotateCw size={13} className="text-brand-primary-text" />{' '}
                {t('studio.properties.rotation')}
              </span>
              <span className="font-mono text-xs text-white/40">
                {transform.rotation}°
              </span>
            </div>
            <input
              type="range"
              aria-label={t('studio.properties.rotation')}
              min="-180"
              max="180"
              step="5"
              value={transform.rotation}
              onPointerDown={commitContinuous}
              onChange={(e) =>
                handleTransformChange('rotation', parseInt(e.target.value, 10))
              }
              className="w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-white/60 font-medium">
                {t('studio.properties.position_x')}
              </span>
              <input
                type="number"
                aria-label={t('studio.properties.position_x')}
                value={transform.x}
                onFocus={commitContinuous}
                onChange={(e) =>
                  handleTransformChange('x', parseInt(e.target.value, 10) || 0)
                }
                className="min-h-12 bg-white/5 border border-white/10 rounded-xl px-4 text-base text-white outline-none focus:border-brand-primary"
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-white/60 font-medium">
                {t('studio.properties.position_y')}
              </span>
              <input
                type="number"
                aria-label={t('studio.properties.position_y')}
                value={transform.y}
                onFocus={commitContinuous}
                onChange={(e) =>
                  handleTransformChange('y', parseInt(e.target.value, 10) || 0)
                }
                className="min-h-12 bg-white/5 border border-white/10 rounded-xl px-4 text-base text-white outline-none focus:border-brand-primary"
              />
            </div>
          </div>

          {isMedia && (
            <>
              <div className="flex flex-col gap-1.5">
                <div className="flex justify-between text-xs text-white/70">
                  <span className="font-medium">
                    {t('studio.properties.opacity')}
                  </span>
                  <span className="font-mono text-xs text-white/40">
                    {Math.round(
                      ((selectedClip as MediaClip).opacity ?? 1) * 100,
                    )}
                    %
                  </span>
                </div>
                <input
                  type="range"
                  aria-label={t('studio.properties.opacity')}
                  min="0"
                  max="1"
                  step="0.05"
                  value={(selectedClip as MediaClip).opacity ?? 1}
                  onPointerDown={commitContinuous}
                  onChange={(e) =>
                    updateClip(selectedClip.id, {
                      opacity: parseFloat(e.target.value),
                    } as Partial<MediaClip>)
                  }
                  className="w-full"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/5">
                <span className="text-xs text-white/70 font-medium">
                  {t('studio.properties.flip')}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      updateClip(
                        selectedClip.id,
                        {
                          flipX: !(selectedClip as MediaClip).flipX,
                        } as Partial<MediaClip>,
                        { history: true },
                      )
                    }
                    className={`p-2 rounded-full border transition-all min-h-11 min-w-11 flex items-center justify-center ${
                      (selectedClip as MediaClip).flipX
                        ? 'bg-brand-primary border-brand-primary text-white'
                        : 'bg-white/5 border-white/10 text-white/60 hover:text-white'
                    }`}
                    title={t('studio.properties.flip_h')}
                    aria-label={t('studio.properties.flip_h')}
                  >
                    <FlipHorizontal size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateClip(
                        selectedClip.id,
                        {
                          flipY: !(selectedClip as MediaClip).flipY,
                        } as Partial<MediaClip>,
                        { history: true },
                      )
                    }
                    className={`p-2 rounded-full border transition-all min-h-11 min-w-11 flex items-center justify-center ${
                      (selectedClip as MediaClip).flipY
                        ? 'bg-brand-primary border-brand-primary text-white'
                        : 'bg-white/5 border-white/10 text-white/60 hover:text-white'
                    }`}
                    title={t('studio.properties.flip_v')}
                    aria-label={t('studio.properties.flip_v')}
                  >
                    <FlipVertical size={14} />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'style' && (
        <div className="flex flex-col gap-4">
          {isText && (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-white/80">
                  {t('studio.properties.text_content')}
                </span>
                <textarea
                  aria-label={t('studio.properties.text_content')}
                  value={(selectedClip as TextClip).content}
                  onFocus={commitContinuous}
                  onChange={(e) =>
                    updateClip(selectedClip.id, {
                      content: e.target.value,
                    } as Partial<TextClip>)
                  }
                  className="bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-base text-white w-full outline-none focus:border-brand-primary transition-all resize-none min-h-20"
                  placeholder={t('studio.properties.text_placeholder')}
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs text-white/70 font-medium">
                  {t('studio.properties.align')}
                </span>
                <div className="flex items-center gap-1 bg-white/5 p-1 rounded-full border border-white/10">
                  {[
                    {
                      align: 'left' as const,
                      icon: AlignLeft,
                      label: t('studio.properties.align_left'),
                    },
                    {
                      align: 'center' as const,
                      icon: AlignCenter,
                      label: t('studio.properties.align_center'),
                    },
                    {
                      align: 'right' as const,
                      icon: AlignRight,
                      label: t('studio.properties.align_right'),
                    },
                  ].map((a) => {
                    const Icon = a.icon;
                    const isActive =
                      (selectedClip as TextClip).style.textAlign === a.align;
                    return (
                      <button
                        key={a.align}
                        type="button"
                        onClick={() => {
                          const currentStyle = (selectedClip as TextClip).style;
                          updateClip(
                            selectedClip.id,
                            {
                              style: {
                                ...currentStyle,
                                textAlign: a.align,
                              },
                            } as Partial<TextClip>,
                            { history: true },
                          );
                        }}
                        aria-label={a.label}
                        aria-pressed={isActive}
                        className={`p-1.5 rounded-full transition-colors min-h-11 min-w-11 flex items-center justify-center ${
                          isActive
                            ? 'bg-brand-primary text-white'
                            : 'text-white/40 hover:text-white'
                        }`}
                      >
                        <Icon size={14} />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex justify-between text-xs text-white/70">
                  <span>{t('studio.properties.font_size')}</span>
                  <span className="font-mono text-white/40">
                    {(selectedClip as TextClip).style.fontSize}px
                  </span>
                </div>
                <input
                  type="range"
                  aria-label={t('studio.properties.font_size')}
                  min="16"
                  max="120"
                  value={(selectedClip as TextClip).style.fontSize}
                  onPointerDown={commitContinuous}
                  onChange={(e) => {
                    const currentStyle = (selectedClip as TextClip).style;
                    updateClip(selectedClip.id, {
                      style: {
                        ...currentStyle,
                        fontSize: parseInt(e.target.value, 10),
                      },
                    } as Partial<TextClip>);
                  }}
                  className="w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5">
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-white/60 font-medium">
                    {t('studio.properties.text_color')}
                  </span>
                  <input
                    type="color"
                    aria-label={t('studio.properties.text_color')}
                    value={(selectedClip as TextClip).style.color || '#ffffff'}
                    onFocus={commitContinuous}
                    onChange={(e) => {
                      const currentStyle = (selectedClip as TextClip).style;
                      updateClip(selectedClip.id, {
                        style: { ...currentStyle, color: e.target.value },
                      } as Partial<TextClip>);
                    }}
                    className="w-full h-11 rounded-xl cursor-pointer bg-white/5 border border-white/10 p-1"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-white/60 font-medium">
                    {t('studio.properties.box_bg')}
                  </span>
                  <input
                    type="color"
                    aria-label={t('studio.properties.box_bg')}
                    value={
                      (selectedClip as TextClip).style.backgroundColor ===
                      'transparent'
                        ? '#000000'
                        : (selectedClip as TextClip).style.backgroundColor ||
                          '#000000'
                    }
                    onFocus={commitContinuous}
                    onChange={(e) => {
                      const currentStyle = (selectedClip as TextClip).style;
                      updateClip(selectedClip.id, {
                        style: {
                          ...currentStyle,
                          backgroundColor: e.target.value,
                        },
                      } as Partial<TextClip>);
                    }}
                    className="w-full h-11 rounded-xl cursor-pointer bg-white/5 border border-white/10 p-1"
                  />
                </div>
              </div>
            </>
          )}

          {isMedia && (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold text-white/80">
                {t('studio.filters.title')}
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {filters.map((filter) => (
                  <button
                    key={filter.key}
                    type="button"
                    onClick={() =>
                      updateClip(
                        selectedClip.id,
                        { filter: filter.value } as Partial<MediaClip>,
                        { history: true },
                      )
                    }
                    aria-pressed={
                      ((selectedClip as MediaClip).filter ?? '') ===
                      (filter.value ?? '')
                    }
                    className={`px-2 py-2 text-xs font-semibold rounded-xl border transition-all min-h-11 ${
                      (selectedClip as MediaClip).filter === filter.value ||
                      (!filter.value && !(selectedClip as MediaClip).filter)
                        ? 'bg-brand-primary border-brand-primary text-white shadow-md'
                        : 'bg-white/5 border-white/5 text-white/70 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {t(`studio.filters.${filter.key}`)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'audio' && hasAudioTab && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between text-xs text-white/70">
              <span className="font-medium">
                {t('studio.properties.volume')}
              </span>
              <span className="font-mono text-white/40">
                {Math.round(((selectedClip as MediaClip).volume ?? 1) * 100)}%
              </span>
            </div>
            <input
              type="range"
              aria-label={t('studio.properties.volume')}
              min="0"
              max="2"
              step="0.05"
              value={(selectedClip as MediaClip).volume ?? 1}
              onPointerDown={commitContinuous}
              onChange={(e) =>
                updateClip(selectedClip.id, {
                  volume: parseFloat(e.target.value),
                } as Partial<MediaClip>)
              }
              className="w-full"
            />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-white/80">
              {t('studio.properties.speed')}
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {[0.5, 1.0, 1.5, 2.0].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() =>
                    updateClip(
                      selectedClip.id,
                      { speed: s } as Partial<MediaClip>,
                      { history: true },
                    )
                  }
                  className={`py-1.5 text-xs font-bold rounded-xl border transition-all min-h-11 ${
                    ((selectedClip as MediaClip).speed ?? 1) === s
                      ? 'bg-brand-primary border-brand-primary text-white'
                      : 'bg-white/5 border-white/10 text-white/60 hover:text-white'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
