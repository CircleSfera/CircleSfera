import {
  ArrowLeft,
  Image,
  Mic,
  MoreVertical,
  Phone,
  Smile,
  Video,
} from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import valley from '../../../assets/marketing/photos/valley.webp';
import UserAvatar from '../../UserAvatar';
import { PhoneStatusBar } from '../LandingPhone';
import { useScene } from '../useMotion';

const FRIEND = 'ana';

const MESSAGES = [
  { key: 'm1', time: '18:13' },
  { key: 'm2', time: '18:15', mine: true },
  { key: 'm3', time: '18:16', picture: valley },
  // One after another of the same person: closer, and with one picture.
  { key: 'm4', time: '18:18', follows: true, arrives: true },
  { key: 'm5', time: '18:19', mine: true, arrives: true },
];

// The talk is there from the start; its last two messages arrive.
function scene(timeline: gsap.core.Timeline) {
  timeline
    .set('[data-m=arrives]', { autoAlpha: 0, y: 14 }, 0)
    .set('[data-m=typing]', { autoAlpha: 1 }, 0.8)
    .fromTo(
      '[data-m=dot]',
      { yPercent: 0 },
      {
        yPercent: -70,
        duration: 0.3,
        stagger: 0.2,
        repeat: 3,
        yoyo: true,
        ease: 'sine.inOut',
      },
      0.8,
    )
    .set('[data-m=typing]', { autoAlpha: 0 }, 2.5)
    .to(
      '[data-m=arrives]',
      {
        autoAlpha: 1,
        y: 0,
        duration: 0.4,
        stagger: 1.4,
        ease: 'back.out(1.6)',
      },
      2.5,
    )
    // Time to read it before it starts again.
    .to('[data-m=arrives]', { autoAlpha: 0, duration: 0.4 }, 8);
}

function Message({ message }: { message: (typeof MESSAGES)[number] }) {
  const { t } = useTranslation();
  const { mine, picture, follows, arrives } = message;
  return (
    <div
      data-m={arrives ? 'arrives' : undefined}
      className={`flex items-end pb-0.5 ${follows ? 'pt-1' : 'pt-4'} ${mine ? 'justify-end' : 'justify-start'}`}
    >
      {!mine && (
        <span className="mr-2 flex w-10 shrink-0 justify-center">
          {follows || <UserAvatar alt="" name={FRIEND} />}
        </span>
      )}
      <div
        className={`flex max-w-[82%] flex-col ${mine ? 'items-end' : 'items-start'}`}
      >
        <div className="relative">
          <div
            className={`relative rounded-2xl px-5 py-2 text-[calc(15*var(--phone-unit))] leading-relaxed text-white shadow-lg ${follows ? 'mt-1' : 'mt-3'} ${
              mine
                ? 'rounded-tr-sm bg-linear-to-br from-brand-primary to-brand-secondary shadow-brand-primary/20'
                : `phone-panel border border-white/10 shadow-black/40 ${follows ? '' : 'rounded-tl-sm'}`
            }`}
          >
            {picture && (
              <div className="-mx-5 -mt-2 mb-2 overflow-hidden rounded-t-[inherit]">
                <img src={picture} alt="" className="w-full object-cover" />
              </div>
            )}
            <div className="relative">
              <span>{t(`landing.screens.chat.${message.key}`)}</span>
              {/* Room for the time, which is laid over the end. */}
              <span className="inline-block h-4 w-16" />{' '}
            </div>
            <span className="absolute bottom-1 right-2.5 flex items-center gap-1 pl-2 text-xs text-white/80">
              <span className="flex items-center gap-1 tabular-nums leading-none opacity-80">
                {message.time}
                {mine && (
                  <span className="ml-0.5 flex">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      className="h-3.5 w-3.5 opacity-60"
                    >
                      <path
                        d="M5 13L9 17L19 7"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                )}
              </span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Typing() {
  const { t } = useTranslation();
  return (
    <span
      data-m="typing"
      className="invisible absolute left-2 top-4 flex items-center gap-1 rounded-lg rounded-bl-sm border border-white/10 bg-white/5 px-2 py-1 text-xs font-bold tracking-wider text-brand-primary-text"
    >
      {t('chat.typing')}
      {['first', 'second', 'third'].map((dot) => (
        <span
          key={dot}
          data-m="dot"
          className="mt-1 h-1 w-1 rounded-full bg-brand-primary"
        />
      ))}
    </span>
  );
}

/** Direct: a talk with words and a photo, with the measures of the app. */
export function LandingChatScreen({ playing }: { playing: boolean }) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, scene);

  return (
    <div
      ref={root}
      className="absolute inset-0 flex flex-col bg-surface-elevated"
    >
      <PhoneStatusBar />
      <div className="relative z-10 flex shrink-0 items-center justify-between border-b border-white/10 bg-black/20 px-4 py-3 shadow-2xl">
        <div className="mr-4 flex min-w-0 flex-1 items-center gap-3">
          <span className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center text-white/80">
            <ArrowLeft className="h-6 w-6" />
          </span>
          <UserAvatar alt="" name={FRIEND} className="shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
            <span className="font-bold leading-tight tracking-tight text-white">
              Ana Martín
            </span>
            <span className="font-semibold text-white/60">@{FRIEND}</span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1 text-white/60">
          <span className="flex h-11 w-11 items-center justify-center">
            <Phone className="h-5 w-5" />
          </span>
          <span className="flex h-11 w-11 items-center justify-center">
            <Video className="h-6 w-6" />
          </span>
          <span className="ml-1 flex h-11 w-11 items-center justify-center">
            <MoreVertical className="h-5.5 w-5.5" />
          </span>
        </div>
      </div>

      <div className="min-h-0 flex-1 px-6 py-4">
        {MESSAGES.map((message) => (
          <div key={message.key} className="relative">
            {/* The other person is seen writing where their message goes. */}
            {message.arrives && !message.mine && <Typing />}
            <Message message={message} />
          </div>
        ))}
      </div>

      <div className="shrink-0 px-4 py-3">
        <div className="phone-panel flex items-end gap-1 rounded-2xl border border-white/10 p-1 text-white/60 shadow-2xl shadow-black/50">
          <span className="mb-0.5 ml-0.5 shrink-0 p-3">
            <Image className="h-5.5 w-5.5" strokeWidth={1.5} />
          </span>
          <span
            data-field
            className="flex h-12 flex-1 items-center px-2 text-[calc(15*var(--phone-unit))] text-white/40"
          >
            {t('chat.type_message')}
          </span>
          <span className="mb-0.5 shrink-0 p-3">
            <Smile className="h-5.5 w-5.5" strokeWidth={1.5} />
          </span>
          <span className="mb-0.5 mr-0.5 shrink-0 px-1">
            <span className="block p-3">
              <Mic className="h-5.5 w-5.5" strokeWidth={1.5} />
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
