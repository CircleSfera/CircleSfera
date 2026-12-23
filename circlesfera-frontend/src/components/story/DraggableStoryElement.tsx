import type React from 'react';
import { useTranslation } from 'react-i18next';
import type { StoryElement } from '../../types';
import { SharedPostCardView } from '../interactive/SharedPostSticker';
import {
  AnswerCardPreview,
  CountdownStickerPreview,
  HashtagStickerPreview,
  INTERACTIVE_WIDTH_PCT,
  isLiveElement,
  isPollElement,
  isQnaElement,
  LinkStickerPreview,
  LocationStickerPreview,
  MentionStickerPreview,
  MusicStickerPreview,
  PollStickerPreview,
  parseAnswerPayload,
  parseCountdownPayload,
  parseHashtagPayload,
  parseLinkPayload,
  parseLocationPayload,
  parseMentionPayload,
  parseMusicPayload,
  parsePollPayload,
  parsePostPayload,
  parseQnaPayload,
  parseQuizPayload,
  parseSliderPayload,
  QnaStickerPreview,
  QuizStickerPreview,
  SliderStickerPreview,
} from './storyInteractive';
import { getTextStyleCSS } from './storyTextStyles';

export interface DraggableStoryElementProps {
  el: StoryElement;
  /** How large the canvas shows, against its size at rest. */
  canvasScale?: number;
  isSelected: boolean;
  /** Under the fingers: above every other piece, the selected one too. */
  isActive?: boolean;
  hidden?: boolean;
  dimmed?: boolean;
  /** Held over the bin: it shrinks to say it goes if dropped. */
  overBin?: boolean;
  /** A finger came down on it; the gestures of the stage take it from here. */
  onPointerDown: (el: StoryElement, e: React.PointerEvent) => void;
}

/**
 * One piece of the story (text, emoji, poll or question), placed by its
 * position from the centre of the canvas, its scale and its angle. Moving,
 * scaling and turning it is done by `useStoryGestures`.
 */
export default function DraggableStoryElement({
  el,
  canvasScale = 1,
  isSelected,
  isActive = false,
  hidden,
  dimmed,
  overBin,
  onPointerDown,
}: DraggableStoryElementProps) {
  const { t } = useTranslation();
  const poll = isPollElement(el) ? parsePollPayload(el.content) : null;
  const qna = isQnaElement(el) ? parseQnaPayload(el.content) : null;
  const quiz = parseQuizPayload(el);
  const slider = parseSliderPayload(el);
  const hashtag = parseHashtagPayload(el);
  const mention = parseMentionPayload(el);
  const location = parseLocationPayload(el);
  const answer = parseAnswerPayload(el);
  const countdown = parseCountdownPayload(el);
  const link = parseLinkPayload(el);
  const music = parseMusicPayload(el);
  const sharedPost = parsePostPayload(el);
  // Live on the story, not painted into its picture.
  const isLive = isLiveElement(el);
  // At the width of a sticker; a hashtag, a mention or a place takes its own.
  const isInteractive = Boolean(
    poll || qna || quiz || slider || answer || countdown,
  );
  const isPlainText = el.type === 'text';

  if (hidden) return null;

  const scale = el.scale * canvasScale * (overBin ? 0.45 : 1);
  /** A share of the canvas as it is at rest, which the scale then reduces. */
  const ofCanvas = (percent: number) => `${percent / canvasScale}%`;
  return (
    <div
      onPointerDown={(e) => onPointerDown(el, e)}
      style={{
        position: 'absolute',
        left: '50%',
        top: '50%',
        transform: `translate(${el.x * canvasScale}px, ${el.y * canvasScale}px) translate(-50%, -50%) scale(${scale}) rotate(${el.rotation}deg)`,
        zIndex: isActive ? 210 : isSelected ? 200 : (el.zIndex ?? 100),
        // Placed from the middle, it would only be given the half of the
        // canvas to its right: it is as wide as what it holds. A text that
        // was not laid out yet breaks near the edges, with room for the
        // border and the padding around it.
        width: isInteractive ? ofCanvas(INTERACTIVE_WIDTH_PCT) : 'max-content',
        maxWidth:
          isPlainText && !el.written
            ? `calc(${ofCanvas(90)} + 8px)`
            : undefined,
        opacity:
          dimmed || overBin ? 0.4 : isInteractive ? 1 : (el.opacity ?? 1),
      }}
      data-testid="story-element"
      // A poll or a question is answered on the story itself, not painted
      // into its picture.
      data-export-ignore={isLive ? 'true' : undefined}
      className={`absolute cursor-move touch-none select-none border-2 border-transparent rounded-2xl p-0.5 transition-opacity`}
    >
      {/* The mark of the selected piece, over its own border: for whoever
          edits, never part of the picture. */}
      {isSelected ? (
        <span
          data-export-ignore="true"
          data-testid="story-element-selected"
          className="absolute -inset-0.5 rounded-2xl border-2 border-white/55 pointer-events-none"
          aria-hidden
        />
      ) : null}
      {sharedPost ? (
        <SharedPostCardView card={sharedPost} />
      ) : poll ? (
        <PollStickerPreview
          question={poll.question}
          options={poll.options}
          label={t('createPost.storyComposer.tool_poll')}
        />
      ) : quiz ? (
        <QuizStickerPreview
          quiz={quiz}
          label={t('createPost.storyComposer.tool_quiz')}
        />
      ) : slider ? (
        <SliderStickerPreview
          slider={slider}
          label={t('createPost.storyComposer.tool_slider')}
        />
      ) : countdown ? (
        <CountdownStickerPreview
          countdown={countdown}
          label={t('createPost.storyComposer.tool_countdown')}
        />
      ) : music ? (
        <MusicStickerPreview track={music} />
      ) : link ? (
        <LinkStickerPreview link={link} />
      ) : hashtag ? (
        <HashtagStickerPreview tag={hashtag.tag} />
      ) : mention ? (
        <MentionStickerPreview username={mention.username} />
      ) : location ? (
        <LocationStickerPreview name={location.name} />
      ) : answer ? (
        <AnswerCardPreview prompt={answer.prompt} answer={answer.answer} />
      ) : qna ? (
        <QnaStickerPreview
          prompt={qna.prompt}
          label={t('createPost.storyComposer.tool_qna')}
          hint={t('createPost.storyComposer.qna_preview_hint')}
        />
      ) : (
        <div
          className={`relative rounded-lg select-none transition-all duration-300
          ${el.type === 'sticker' ? 'text-6xl' : ''}
          ${
            el.textStyle === 'box' || el.textStyle === 'box-shadow'
              ? 'bg-black/70 backdrop-blur-md px-2.5 py-1'
              : el.type === 'text'
                ? 'px-1 py-0.5'
                : ''
          }
          ${el.textStyle === 'box-shadow' ? 'shadow-[0_10px_30px_rgba(0,0,0,0.4),0_0_0_1px_rgba(255,255,255,0.05)]' : ''}
          ${el.textStyle === 'neon' ? 'font-bold' : ''}
        `}
          style={getTextStyleCSS(el)}
        >
          {el.written ? el.written.lines.join('\n') : el.content}
        </div>
      )}
    </div>
  );
}
