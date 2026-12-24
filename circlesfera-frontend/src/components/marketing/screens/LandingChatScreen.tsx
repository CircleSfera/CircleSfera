import { ArrowLeft, Image, Mic, Phone, Play, Smile, Video } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import sunset from '../../../assets/marketing/scenes/sunset.svg';
import UserAvatar from '../../UserAvatar';
import { PhoneStatusBar } from '../LandingPhone';
import { useScene } from '../useMotion';

// How tall each stroke of the voice note is, out of ten.
const VOICE = [3, 6, 4, 8, 10, 6, 7, 3, 5, 9, 7, 4, 6, 8, 5, 3, 6, 4, 2, 3].map(
  (height, place) => ({ id: `stroke-${place}`, height }),
);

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
  timeline
    .fromTo(
      '[data-m=stroke]',
      { opacity: 0.4 },
      { opacity: 1, duration: 0.12, stagger: 0.12 },
      at,
    )
    // Time to read it before it starts again.
    .to({}, { duration: 1.5 });
}

function Message({ mine, children }: { mine?: boolean; children: ReactNode }) {
  return (
    <div className={`relative max-w-[78%] ${mine ? 'self-end' : 'self-start'}`}>
      {!mine && (
        <span
          data-m="typing"
          className="invisible absolute left-0 top-0 flex h-10 items-center gap-1.5 rounded-2xl rounded-tl-sm border border-white/10 bg-surface-raised px-4"
        >
          {['a', 'b', 'c'].map((dot) => (
            <span key={dot} className="h-1.5 w-1.5 rounded-full bg-white/60" />
          ))}
        </span>
      )}
      <div
        data-m="message"
        className={`overflow-hidden rounded-2xl text-base leading-snug text-white ${
          mine
            ? 'origin-top-right rounded-tr-sm bg-linear-to-br from-brand-primary to-brand-secondary'
            : 'origin-top-left rounded-tl-sm border border-white/10 bg-surface-raised'
        }`}
      >
        {children}
      </div>
    </div>
  );
}

/** Direct: a talk with words, a photo and a voice note. */
export function LandingChatScreen({ playing }: { playing: boolean }) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, scene);

  return (
    <div ref={root} className="absolute inset-0 flex flex-col bg-surface-base">
      <PhoneStatusBar />
      <div className="flex h-16 shrink-0 items-center gap-3 border-b border-white/10 px-4 text-white">
        <ArrowLeft className="h-6 w-6" />
        <UserAvatar alt="" name="ana" isOnline />
        <span className="grid flex-1">
          <span className="text-sm font-bold leading-tight">Ana Martín</span>
          <span className="text-xs text-white/60">{t('chat.active_now')}</span>
        </span>
        <Phone className="h-5 w-5" />
        <Video className="ml-2 h-6 w-6" />
      </div>

      <div className="flex flex-1 flex-col justify-end gap-3 px-4 pb-3">
        <Message>
          <p className="px-4 py-2.5">{t('landing.screens.chat.m1')}</p>
        </Message>
        <Message mine>
          <p className="px-4 py-2.5">{t('landing.screens.chat.m2')}</p>
        </Message>
        <Message>
          <img src={sunset} alt="" className="h-64 w-60 object-cover" />
          <p className="px-4 py-2.5">{t('landing.screens.chat.m3')}</p>
        </Message>
        <Message mine>
          <div className="flex items-center gap-3 px-3 py-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20">
              <Play className="h-4 w-4 fill-white" />
            </span>
            <span className="flex h-7 items-center gap-0.5">
              {VOICE.map(({ id, height }) => (
                <span
                  key={id}
                  data-m="stroke"
                  className="w-0.75 rounded-full bg-white"
                  style={{ height: `${height * 10}%` }}
                />
              ))}
            </span>
            <span className="text-xs tabular-nums">0:07</span>
          </div>
        </Message>
        <Message>
          <p className="px-4 py-2.5">{t('landing.screens.chat.m4')}</p>
        </Message>
      </div>

      <div className="mx-4 mb-7 flex h-12 shrink-0 items-center gap-3 rounded-full border border-white/10 bg-surface-raised px-4 text-base text-white/60">
        <Image className="h-5 w-5" />
        <span className="flex-1">{t('chat.type_message')}</span>
        <Smile className="h-5 w-5" />
        <Mic className="h-5 w-5" />
      </div>
    </div>
  );
}
