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
import sunset from '../../../assets/marketing/scenes/sunset.svg';
import UserAvatar from '../../UserAvatar';
import { PhoneStatusBar } from '../LandingPhone';
import { useScene } from '../useMotion';

const FRIEND = 'ana';

const MESSAGES = [
  { key: 'm1', time: '18:13' },
  { key: 'm2', time: '18:15', mine: true },
  { key: 'm3', time: '18:16', picture: sunset },
  // One after another of the same person: closer, and with one picture.
  { key: 'm4', time: '18:18', follows: true },
];

function scene(timeline: gsap.core.Timeline, root: HTMLElement) {
  const messages = root.querySelectorAll('[data-m=message]');
  timeline.set(messages, { autoAlpha: 0, y: 14, scale: 0.94 }, 0);
  let at = 0.3;
  for (const message of messages) {
    // Whoever is on the other side is seen writing before each of theirs.
    const writing = message.parentElement?.querySelector('[data-m=typing]');
    if (writing) {
      timeline
        .set(writing, { autoAlpha: 1 }, at)
        .fromTo(
          writing.children,
          { yPercent: 0 },
          {
            yPercent: -70,
            duration: 0.22,
            stagger: 0.12,
            repeat: 1,
            yoyo: true,
            ease: 'sine.inOut',
          },
          at,
        )
        .set(writing, { autoAlpha: 0 }, at + 0.95);
      at += 1;
    }
    timeline.to(
      message,
      { autoAlpha: 1, y: 0, scale: 1, duration: 0.4, ease: 'back.out(1.6)' },
      at,
    );
    at += 0.9;
  }
  // Time to read it before it starts again.
  timeline.to({}, { duration: 3 });
}

function Message({ message }: { message: (typeof MESSAGES)[number] }) {
  const { t } = useTranslation();
  const { mine, picture, follows } = message;
  return (
    <div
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
          {!mine && (
            <span
              data-m="typing"
              className="phone-panel invisible absolute bottom-0 left-0 flex h-10 items-center gap-1.5 rounded-2xl rounded-tl-sm border border-white/10 px-5"
            >
              {['a', 'b', 'c'].map((dot) => (
                <span
                  key={dot}
                  className="h-1.5 w-1.5 rounded-full bg-white/60"
                />
              ))}
            </span>
          )}
          <div
            data-m="message"
            className={`relative rounded-2xl px-5 py-2 text-[calc(15*var(--phone-unit))] leading-relaxed text-white shadow-lg ${follows ? 'mt-1' : 'mt-3'} ${
              mine
                ? 'origin-bottom-right rounded-tr-sm bg-linear-to-br from-brand-primary to-brand-secondary shadow-brand-primary/20'
                : `phone-panel origin-bottom-left border border-white/10 shadow-black/40 ${follows ? '' : 'rounded-tl-sm'}`
            }`}
          >
            {picture && (
              <div className="-mx-2 -mt-2 mb-2 overflow-hidden rounded-t-xl">
                <img src={picture} alt="" className="max-w-full object-cover" />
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
          <Message key={message.key} message={message} />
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
