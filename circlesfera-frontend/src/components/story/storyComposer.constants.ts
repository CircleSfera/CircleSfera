import type { StoryElement } from '../../types';

export const FONTS = [
  { name: 'Outfit', label: 'Outfit', style: 'sans-serif' },
  { name: 'Inter', label: 'Inter', style: 'sans-serif' },
  { name: 'Playfair Display', label: 'Playfair', style: 'serif' },
  { name: 'Space Grotesk', label: 'Space', style: 'sans-serif' },
  { name: 'DM Serif Display', label: 'DM Serif', style: 'serif' },
  { name: 'Bebas Neue', label: 'Bebas', style: 'sans-serif' },
  { name: 'Pacifico', label: 'Pacifico', style: 'cursive' },
  { name: 'Permanent Marker', label: 'Marker', style: 'cursive' },
  { name: 'Dancing Script', label: 'Dancing', style: 'cursive' },
  { name: 'Caveat', label: 'Caveat', style: 'cursive' },
] as const;

/** The fonts that come with Stories Plus. */
export const PLUS_FONTS = [
  { name: 'Abril Fatface', label: 'Abril', style: 'serif' },
  { name: 'Righteous', label: 'Righteous', style: 'sans-serif' },
  { name: 'Bungee Inline', label: 'Bungee', style: 'sans-serif' },
  { name: 'Great Vibes', label: 'Vibes', style: 'cursive' },
  { name: 'Pirata One', label: 'Pirata', style: 'serif' },
  { name: 'Press Start 2P', label: 'Pixel', style: 'monospace' },
] as const;

export const TAKEOVER_TEXT_STYLES: {
  id: NonNullable<StoryElement['textStyle']>;
  labelKey: string;
}[] = [
  { id: 'classic', labelKey: 'text_style_classic' },
  { id: 'box', labelKey: 'text_style_modern' },
  { id: 'box-shadow', labelKey: 'text_style_box_shadow' },
  { id: 'neon', labelKey: 'text_style_neon' },
  { id: 'outline', labelKey: 'text_style_outline' },
  { id: 'shadow', labelKey: 'text_style_shadow' },
  { id: 'retro', labelKey: 'text_style_retro' },
];

export const GRADIENT_PRESETS: [string, string][] = [
  ['#ff6b6b', '#feca57'],
  ['#a29bfe', '#6c5ce7'],
  ['#fd79a8', '#e84393'],
  ['#00cec9', '#0984e3'],
  ['#55efc4', '#00b894'],
  ['#fdcb6e', '#e17055'],
];

/** The brush size the draw tool starts at and returns to on a double tap. */
export const DEFAULT_BRUSH_WIDTH = 5;
/** The sizes a brush takes, in pixels. */
export const BRUSH_WIDTH_MIN = 2;
export const BRUSH_WIDTH_MAX = 40;

/** The colours of the story editor, the same for text and drawing. */
export const STORY_COLORS = [
  '#ffffff',
  '#000000',
  '#ff3b30',
  '#ff9500',
  '#ffcc00',
  '#34c759',
  '#5ac8fa',
  '#007aff',
  '#5856d6',
  '#af52de',
  '#ff2d55',
  '#a2845e',
  '#884cff',
] as const;

export const POLL_QUESTION_MAX = 120;
export const POLL_OPTION_MAX = 32;
export const QNA_PROMPT_MAX = 120;
/** A poll or a quiz has two to four options. */
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 4;
export const HASHTAG_MAX = 50;
/** Stickers a story carries at most; the server holds the same limit. */
export const STORY_STICKER_MAX = 10;
/** The emoji a slider can carry; the first is the one it starts with. */
export const SLIDER_EMOJIS = ['😍', '🔥', '😂', '😮', '😢', '👏', '💯', '❤️'];

export const POLL_SUGGESTION_KEYS = [
  'createPost.storyComposer.poll_suggestion_1',
  'createPost.storyComposer.poll_suggestion_2',
  'createPost.storyComposer.poll_suggestion_3',
] as const;

export const QNA_SUGGESTION_KEYS = [
  'createPost.storyComposer.qna_suggestion_1',
  'createPost.storyComposer.qna_suggestion_2',
  'createPost.storyComposer.qna_suggestion_3',
] as const;

export type StoryTemplate = {
  id: 'quote' | 'announce' | 'minimal' | 'gradient' | 'neon';
  bg: string;
  elements: Omit<StoryElement, 'id'>[];
};

// The words of a template are the key of their text, under
// `createPost.storyComposer.template_texts`; the panel puts them in the
// person's language.
export const TEMPLATES: StoryTemplate[] = [
  {
    id: 'quote',
    bg: 'linear-gradient(135deg, #0c0c1d 0%, #1a1a3e 50%, #2d1b69 100%)',
    elements: [
      {
        type: 'text',
        content: 'quote',
        fontSize: 32,
        fontFamily: 'Playfair Display',
        textStyle: 'classic',
        color: '#FFFFFF',
        x: 0,
        y: -20,
        scale: 1,
        rotation: 0,
        width: 280,
        align: 'center',
        opacity: 1,
      },
      {
        type: 'text',
        content: 'author',
        fontSize: 16,
        fontFamily: 'Inter',
        textStyle: 'classic',
        color: '#FFFFFF80',
        x: 0,
        y: 60,
        scale: 1,
        rotation: 0,
        width: 280,
        align: 'center',
        opacity: 0.6,
      },
    ],
  },
  {
    id: 'announce',
    bg: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
    elements: [
      {
        type: 'sticker',
        content: '🎉',
        x: 0,
        y: -80,
        scale: 2,
        rotation: 0,
        opacity: 1,
      },
      {
        type: 'text',
        content: 'announcement',
        fontSize: 28,
        fontFamily: 'Bebas Neue',
        textStyle: 'box',
        color: '#FFFFFF',
        x: 0,
        y: 20,
        scale: 1,
        rotation: 0,
        width: 300,
        align: 'center',
        opacity: 1,
      },
      {
        type: 'text',
        content: 'details',
        fontSize: 16,
        fontFamily: 'Inter',
        textStyle: 'classic',
        color: '#FFFFFFAA',
        x: 0,
        y: 80,
        scale: 1,
        rotation: 0,
        width: 260,
        align: 'center',
        opacity: 0.7,
      },
    ],
  },
  {
    id: 'minimal',
    bg: '#000000',
    elements: [
      {
        type: 'text',
        content: 'your_text',
        fontSize: 48,
        fontFamily: 'Outfit',
        textStyle: 'classic',
        color: '#FFFFFF',
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        width: 300,
        align: 'center',
        opacity: 1,
      },
    ],
  },
  {
    id: 'gradient',
    bg: 'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)',
    elements: [
      {
        type: 'text',
        content: 'hello',
        fontSize: 64,
        fontFamily: 'Bebas Neue',
        textStyle: 'classic',
        color: '#FFFFFF',
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        width: 300,
        align: 'center',
        opacity: 1,
      },
    ],
  },
  {
    id: 'neon',
    bg: 'linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)',
    elements: [
      {
        type: 'text',
        content: 'glow',
        fontSize: 56,
        fontFamily: 'Permanent Marker',
        textStyle: 'neon',
        color: '#00ff88',
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        width: 300,
        align: 'center',
        opacity: 1,
      },
    ],
  },
];

export const STICKER_CATEGORIES = [
  {
    label: 'Popular',
    items: [
      '🔥',
      '❤️',
      '😂',
      '😍',
      '🎉',
      '👍',
      '👏',
      '💯',
      '✨',
      '🙌',
      '💕',
      '😎',
      '🥳',
      '💪',
      '😊',
    ],
  },
  {
    label: 'Faces',
    items: [
      '😀',
      '😃',
      '😄',
      '😁',
      '🤣',
      '😅',
      '😆',
      '🥹',
      '🤪',
      '😜',
      '🤩',
      '🥰',
      '😇',
      '🤗',
      '🤭',
    ],
  },
  {
    label: 'Reactions',
    items: [
      '💀',
      '😭',
      '🫠',
      '🤯',
      '🫣',
      '🤔',
      '😤',
      '😈',
      '👀',
      '🫡',
      '👁️',
      '🫶',
      '🤌',
      '💅',
      '🙄',
    ],
  },
  {
    label: 'Objects',
    items: [
      '🎯',
      '💎',
      '🏆',
      '🎨',
      '📸',
      '🎵',
      '🌟',
      '⚡',
      '🦋',
      '🌈',
      '🍕',
      '☕',
      '🎭',
      '🔮',
      '👑',
    ],
  },
  {
    label: 'Nature',
    items: [
      '🌸',
      '🌺',
      '🌻',
      '🍀',
      '🌿',
      '☀️',
      '🌙',
      '⭐',
      '🌊',
      '🔥',
      '❄️',
      '🌴',
      '🌵',
      '🍁',
      '🌾',
    ],
  },
];

/**
 * The backgrounds that come with Stories Plus. Each starts with a linear or
 * radial gradient, which is how the canvas tells a picture from a colour.
 */
export const PLUS_BACKGROUNDS = [
  // Northern lights
  'radial-gradient(at 15% 20%, #22d3ee 0%, transparent 50%), radial-gradient(at 85% 30%, #a855f7 0%, transparent 55%), radial-gradient(at 50% 95%, #22c55e 0%, transparent 55%), linear-gradient(160deg, #0b1026 0%, #1b1140 100%)',
  // Dusk
  'linear-gradient(180deg, #1f1147 0%, #6a1b9a 35%, #ff5f6d 70%, #ffc371 100%)',
  // Pearl
  'radial-gradient(at 10% 15%, #ffd6f5 0%, transparent 55%), radial-gradient(at 90% 20%, #c9e4ff 0%, transparent 55%), radial-gradient(at 80% 90%, #d9ffe8 0%, transparent 55%), linear-gradient(135deg, #e9d8ff 0%, #fff1d6 100%)',
  // Deep sea
  'radial-gradient(at 50% 0%, #38bdf8 0%, transparent 60%), radial-gradient(at 10% 80%, #0ea5a4 0%, transparent 50%), linear-gradient(180deg, #075985 0%, #020617 100%)',
  // Embers
  'radial-gradient(at 20% 90%, #f97316 0%, transparent 50%), radial-gradient(at 85% 75%, #e11d48 0%, transparent 55%), linear-gradient(180deg, #1c0a12 0%, #450a0a 100%)',
  // Starry night
  'radial-gradient(circle at 18% 14%, #ffffff 0 2px, transparent 3px), radial-gradient(circle at 72% 9%, #ffffff 0 1.5px, transparent 2.5px), radial-gradient(circle at 44% 27%, #ffffffcc 0 1.5px, transparent 2.5px), radial-gradient(circle at 87% 34%, #ffffff 0 2px, transparent 3px), radial-gradient(circle at 9% 46%, #ffffffcc 0 1.5px, transparent 2.5px), radial-gradient(circle at 61% 52%, #ffffff99 0 1px, transparent 2px), radial-gradient(circle at 28% 66%, #ffffff 0 1.5px, transparent 2.5px), radial-gradient(circle at 80% 71%, #ffffffcc 0 1.5px, transparent 2.5px), linear-gradient(180deg, #020024 0%, #1e1b6b 60%, #4c2a85 100%)',
  // Candy stripes
  'linear-gradient(180deg, #ffffff33 0%, #ffffff00 100%), repeating-linear-gradient(45deg, #ff7eb3 0 24px, #ff9ac6 24px 48px)',
  // Sunburst
  'radial-gradient(circle at 50% 50%, #ffffff55 0%, #ffffff00 55%), repeating-conic-gradient(from 0deg at 50% 50%, #ffa53b 0deg 15deg, #ffc93c 15deg 30deg)',
];

export const GRADIENTS = [
  'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
  'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)',
  'linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)',
  'linear-gradient(135deg, #43e97b 0%, #38f9d7 100%)',
  'linear-gradient(135deg, #fa709a 0%, #fee140 100%)',
  'linear-gradient(135deg, #a18cd1 0%, #fbc2eb 100%)',
  'linear-gradient(135deg, #fad0c4 0%, #ffd1ff 100%)',
  'linear-gradient(135deg, #ffecd2 0%, #fcb69f 100%)',
  'linear-gradient(45deg, #f09433 0%,#e6683c 25%,#dc2743 50%,#cc2366 75%,#bc1888 100%)',
  'linear-gradient(135deg, #89f7fe 0%, #66a6ff 100%)',
  'linear-gradient(135deg, #5ee7df 0%, #b490ca 100%)',
  'linear-gradient(135deg, #f6d365 0%, #fda085 100%)',
  'linear-gradient(135deg, #0c0c1d 0%, #1a1a3e 50%, #2d1b69 100%)',
  'linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)',
  'linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%)',
  'linear-gradient(135deg, #200122 0%, #6f0000 100%)',
  '#000000',
  '#1a1a1a',
  '#FFFFFF',
  '#4158D0',
  '#C850C0',
  '#0ea5e9',
  '#10b981',
  '#f43f5e',
];
