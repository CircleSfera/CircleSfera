import {
  Bookmark,
  Globe,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Send,
} from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import aurora from '../../../assets/marketing/scenes/aurora.svg';
import coffee from '../../../assets/marketing/scenes/coffee.svg';
import sunset from '../../../assets/marketing/scenes/sunset.svg';
import { formatDate } from '../../../utils/format';
import { HeartIcon } from '../../HeartIcon';
import UserAvatar from '../../UserAvatar';
import { PhoneNav } from './PhoneNav';
import { PhoneTopBar } from './PhoneTopBar';

const TABS = ['for_you', 'following', 'favorites'] as const;
const STORIES = [
  { name: 'marta', seen: false },
  { name: 'ana', seen: false },
  { name: 'sara', seen: true },
  { name: 'pedro', seen: true },
];

/** One feed, as in the app: what is paid for comes among the rest, labelled. */
export const HOME_POSTS = [
  { username: 'marta', name: 'Marta Ruiz', hours: 2, picture: sunset },
  {
    username: 'norte',
    name: 'Café Norte',
    hours: 1,
    picture: coffee,
    promoted: true,
  },
  { username: 'sara', name: 'Sara Gil', hours: 5, picture: aurora },
] as const;

type HomePost = (typeof HOME_POSTS)[number];

// In points of the phone: from the top of the page to the first post less the
// room left over it, and from one post to the next.
const FIRST_POST = 187;
const NEXT_POST = 639;

/**
 * Home, drawn with the measures of the app: which feed, the stories and the
 * posts. `shown` is the post the page has been moved to; the first one is seen
 * without moving it. Only that post is seen: no piece of the next one shows
 * under it.
 */
export function PhoneHome({
  shown = 0,
  glides = false,
  overPicture,
}: {
  shown?: number;
  /** Goes from one post to the next by itself. Not where a scene moves it. */
  glides?: boolean;
  /** Something laid over the picture of the first post. */
  overPicture?: ReactNode;
}) {
  const { t } = useTranslation();
  const moved = shown === 0 ? 0 : FIRST_POST + shown * NEXT_POST;

  return (
    <>
      <PhoneTopBar />
      <div
        data-m="page"
        className={
          glides ? 'transition-transform duration-700 ease-out' : undefined
        }
        style={
          {
            transform: `translateY(calc(-${moved} * var(--phone-unit)))`,
          } as CSSProperties
        }
      >
        <div className="flex justify-center pt-3.5">
          <span className="flex gap-1 rounded-full border border-white/12 bg-black/75 p-1 text-sm font-bold">
            {TABS.map((tab, index) => (
              <span
                key={tab}
                className={`relative flex h-11 items-center rounded-full px-4 ${index === 0 ? 'text-white' : 'text-white/60'}`}
              >
                {index === 0 && (
                  <span className="absolute inset-0 rounded-full border border-white/20 bg-white/15" />
                )}
                <span className="relative">{t(`feed.${tab}`)}</span>
              </span>
            ))}
          </span>
        </div>

        <div className="mx-5 mt-4 flex h-23 items-center gap-2.5 overflow-hidden rounded-xl border border-white/10 bg-white/3 p-2 text-xs">
          <span className="grid shrink-0 justify-items-center gap-1 text-white/60">
            <span className="flex h-13 w-13 items-center justify-center rounded-full border border-dashed border-white/30 bg-white/5">
              <Plus className="h-5 w-5" />
            </span>
            {t('story.yours')}
          </span>
          <span className="mx-1 h-8 w-px shrink-0 bg-white/10" />
          {STORIES.map(({ name, seen }, index) => (
            <span
              key={name}
              data-m={index === 0 ? 'first' : undefined}
              className={`grid w-13 shrink-0 justify-items-center gap-1 ${seen ? 'text-white/60' : 'text-white/80'}`}
            >
              <span
                className={`flex h-13 w-13 items-center justify-center rounded-full p-0.75 ${seen ? 'bg-white/20' : 'bg-linear-to-br from-brand-secondary to-brand-primary'}`}
              >
                <span className="flex h-full w-full items-center justify-center rounded-full bg-black">
                  <UserAvatar alt="" name={name} />
                </span>
              </span>
              {name}
            </span>
          ))}
        </div>

        <ol className="mx-4 mt-5.5 grid gap-3">
          {HOME_POSTS.map((post, index) => (
            <PhonePost
              key={post.username}
              post={post}
              seen={index === shown}
              overPicture={index === 0 && overPicture}
            />
          ))}
        </ol>
      </div>
      <PhoneNav current="home" />
    </>
  );
}

function PhonePost({
  post,
  seen,
  overPicture,
}: {
  post: HomePost;
  seen: boolean;
  overPicture?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const written = new Date(Date.now() - post.hours * 3_600_000);

  return (
    <li
      className={`phone-panel overflow-hidden rounded-lg border border-white/6 transition-[opacity,visibility] duration-700 motion-reduce:transition-none ${seen ? '' : 'invisible opacity-0'}`}
    >
      <div className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5">
        <span className="relative">
          <span className="absolute -inset-0.5 rounded-full bg-linear-to-br from-brand-secondary to-brand-primary opacity-55 blur-[1.5px]" />
          <UserAvatar alt="" name={post.username} />
        </span>
        <span className="flex h-11 min-w-0 flex-1 flex-col justify-center text-xs text-white/60">
          <span className="text-sm font-bold leading-tight text-white">
            {post.name}
          </span>
          <span className="mt-0.5 flex items-center gap-1 leading-tight">
            <span className="font-medium">@{post.username}</span>
            <span>·</span>
            <span>{`${post.hours}h`}</span>
            <Globe className="h-3 w-3" />
            {'promoted' in post && (
              <>
                <span>·</span>
                <span className="font-semibold tracking-[0.06em] text-brand-primary-text">
                  {t('post.header.promoted')}
                </span>
              </>
            )}
          </span>
        </span>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center text-white/80">
          <MoreHorizontal className="h-4.5 w-4.5" />
        </span>
      </div>

      <div className="relative">
        <img
          src={post.picture}
          alt=""
          className="aspect-4/5 w-full object-cover"
        />
        {overPicture}
      </div>

      <div className="px-3 pb-2 pt-3">
        <div className="mb-1 flex gap-2 text-white">
          <span
            data-m="like"
            className="relative flex h-11 w-11 items-center justify-center"
          >
            <HeartIcon className="h-5 w-5" />
            <span
              data-m="liked"
              className="absolute inset-0 flex items-center justify-center opacity-0"
            >
              <HeartIcon liked className="h-5 w-5" />
            </span>
          </span>
          {[MessageCircle, Send, Bookmark].map((Icon) => (
            <span
              key={Icon.displayName}
              className="flex h-11 w-11 items-center justify-center last:ml-auto"
            >
              <Icon
                className="h-5 w-5 text-white/60"
                strokeWidth={Icon === MessageCircle ? 1.8 : 2}
              />
            </span>
          ))}
        </div>
        <p className="mb-1.5 pt-2.5 text-sm leading-relaxed text-white/80">
          <span className="mr-1.5 font-bold text-white">{post.username}</span>
          <span>{t(`landing.screens.feed.${post.username}`)}</span>
        </p>
        <p className="mt-0.5 text-xs text-white/60">
          {formatDate(written, i18n.language, {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })}
        </p>
      </div>
    </li>
  );
}
