import { ImageOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStoryStore } from '../../stores/storyStore';
import type { Message } from '../../types';
import MediaThumb from '../common/MediaThumb';

interface SharedStoryProps {
  /** Nothing when whoever reads the message may not see the story any more. */
  story: Message['story'];
  isMe: boolean;
  /** The profile that reads the message. */
  currentUserId?: string;
}

const CARD =
  'mb-3 -mx-2 -mt-1 p-2 rounded-t-[18px] bg-black/20 backdrop-blur-md border-b border-white/5 flex gap-3 items-center w-[calc(100%+1rem)] text-left';

// The longest wait a timer takes.
const LONGEST_WAIT_MS = 2 ** 31 - 1;

/** Whether the time given has passed; it turns true on its own when it does. */
function useHasPassed(time: number): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (time <= now || !Number.isFinite(time)) return;
    const wait = Math.min(Math.max(time - Date.now(), 0), LONGEST_WAIT_MS);
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [time, now]);
  return time <= now;
}

/**
 * The story a message answers or shares. Once it ends its card closes, in an
 * open conversation too, but for its author and for a story that a highlight
 * keeps.
 */
export default function SharedStory({
  story,
  isMe,
  currentUserId,
}: SharedStoryProps) {
  const { t } = useTranslation();
  const openStories = useStoryStore((state) => state.openStories);
  const hasEnded = useHasPassed(
    story?.expiresAt ? new Date(story.expiresAt).getTime() : Infinity,
  );
  const label = !isMe && (
    <span className="text-xs font-bold text-white/60 bg-white/5 px-2 py-0.5 rounded-full w-fit">
      {t('chat.replied_to_story')}
    </span>
  );

  if (
    !story ||
    (hasEnded && !story.openAfterEnd && story.profileId !== currentUserId)
  ) {
    return (
      <div className={CARD}>
        <MediaThumb
          shape="STORY"
          fallback={<ImageOff size={20} aria-hidden />}
        />
        <div className="flex flex-col gap-1 py-1">
          {label}
          <p className="text-xs text-white/60 italic pr-4">
            {t('errors.codes.STORY_NOT_FOUND')}
          </p>
        </div>
      </div>
    );
  }

  const isVideo = story.mediaType === 'video';
  return (
    <button
      type="button"
      onClick={() => openStories([story], 0)}
      className={`${CARD} cursor-pointer hover:bg-black/30 transition-all appearance-none`}
    >
      <MediaThumb
        src={
          isVideo
            ? story.standardUrl || story.url
            : story.thumbnailUrl || story.standardUrl || story.url
        }
        video={isVideo}
        alt={t('common.alt.story')}
        shape="STORY"
      />
      <div className="flex flex-col gap-1 py-1">
        {label}
        <p className="text-xs text-white/60 line-clamp-2 italic pr-4">
          {isVideo
            ? t('chat.watch_video_again')
            : t('chat.view_original_story')}
        </p>
      </div>
    </button>
  );
}
