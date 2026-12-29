import { useTranslation } from 'react-i18next';
import type { StoryElement } from '../../types';
import StoryTextTakeoverChrome from './StoryTextTakeoverChrome';
import {
  FONTS,
  GRADIENT_PRESETS,
  PLUS_FONTS,
  TAKEOVER_TEXT_STYLES,
} from './storyComposer.constants';
import type { StoryPlusOptions } from './storyShare.types';

const ALL_FONTS = [...FONTS, ...PLUS_FONTS];
const PLUS_FONT_NAMES: ReadonlySet<string> = new Set(
  PLUS_FONTS.map((font) => font.name),
);

interface StoryComposerTextChromeProps {
  textTakeover: 'create' | 'edit';
  selectedElementId: string | null;
  textColor: string;
  textStyle: StoryElement['textStyle'];
  textAlign: 'left' | 'center' | 'right';
  textFont: string;
  textFontSize: number;
  textLetterSpacing: number;
  textWidth: number;
  textGradientColors?: [string, string];
  exitTextTakeover: (commit: boolean) => void;
  setTextColor: (c: string) => void;
  setTextGradientColors: (g: [string, string] | undefined) => void;
  setTextStyle: (s: StoryElement['textStyle']) => void;
  setTextAlign: (a: 'left' | 'center' | 'right') => void;
  setTextFont: (f: string) => void;
  setTextFontSize: (n: number) => void;
  setTextLetterSpacing: (n: number) => void;
  setTextWidth: (n: number) => void;
  updateElement: (id: string, updates: Partial<StoryElement>) => void;
  /** The fonts that come with a plan, for a story only. */
  plus?: StoryPlusOptions;
}

/** Live-binds takeover chrome → draft state (+ selected text element while editing). */
export default function StoryComposerTextChrome({
  textTakeover,
  selectedElementId,
  textColor,
  textStyle,
  textAlign,
  textFont,
  textFontSize,
  textLetterSpacing,
  textWidth,
  textGradientColors,
  exitTextTakeover,
  setTextColor,
  setTextGradientColors,
  setTextStyle,
  setTextAlign,
  setTextFont,
  setTextFontSize,
  setTextLetterSpacing,
  setTextWidth,
  updateElement,
  plus,
}: StoryComposerTextChromeProps) {
  const { t } = useTranslation();
  const editing = textTakeover === 'edit' && selectedElementId;

  const patch = (updates: Partial<StoryElement>) => {
    if (editing) updateElement(selectedElementId, updates);
  };

  return (
    <StoryTextTakeoverChrome
      onDone={() => exitTextTakeover(true)}
      textColor={textColor}
      onColorChange={(c) => {
        setTextColor(c);
        setTextGradientColors(undefined);
        patch({ color: c, gradientColors: undefined });
      }}
      textStyle={textStyle}
      onStyleChange={(style) => {
        setTextStyle(style);
        patch({ textStyle: style });
      }}
      align={textAlign}
      onAlignChange={(a) => {
        setTextAlign(a);
        patch({ align: a });
      }}
      styleOptions={TAKEOVER_TEXT_STYLES.map((style) => ({
        id: style.id,
        label: t(`createPost.storyComposer.${style.labelKey}`),
      }))}
      fonts={plus?.known ? ALL_FONTS : FONTS}
      isFontLocked={(font) => !plus?.has && PLUS_FONT_NAMES.has(font)}
      fontFamily={textFont}
      onFontChange={(font) => {
        setTextFont(font);
        patch({ fontFamily: font });
      }}
      fontSize={textFontSize}
      onFontSizeChange={(size) => {
        setTextFontSize(size);
        patch({ fontSize: size });
      }}
      letterSpacing={textLetterSpacing}
      onLetterSpacingChange={(spacing) => {
        setTextLetterSpacing(spacing);
        patch({ letterSpacing: spacing });
      }}
      width={textWidth}
      onWidthChange={(w) => {
        setTextWidth(w);
        patch({ width: w || undefined });
      }}
      gradientColors={textGradientColors}
      onGradientChange={(g) => {
        setTextGradientColors(g);
        patch({ gradientColors: g });
      }}
      gradientPresets={GRADIENT_PRESETS}
    />
  );
}
