/**
 * Story composer canvas layer element.
 * Poll/qna persist via interactive API after story create.
 */
export interface StoryElement {
  id: string;
  type:
    | 'text'
    | 'sticker'
    | 'poll'
    | 'qna'
    | 'quiz'
    | 'slider'
    | 'hashtag'
    | 'mention'
    | 'location'
    | 'answer'
    | 'countdown'
    | 'link'
    | 'music'
    // A card of a post or Frame shared to the story.
    | 'post';
  content: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  color?: string;
  bg?: string;
  textStyle?:
    | 'classic'
    | 'box'
    | 'box-shadow'
    | 'neon'
    | 'outline'
    | 'shadow'
    | 'retro';
  width?: number;
  align?: 'left' | 'center' | 'right';
  fontFamily?: string;
  fontSize?: number;
  letterSpacing?: number;
  opacity?: number;
  gradientColors?: [string, string];
  /** A text as it was written: its lines, and the width it took, in px. */
  written?: { lines: string[]; width: number };
  zIndex?: number;
}
