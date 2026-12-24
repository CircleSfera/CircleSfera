import { Menu } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../../utils/format';
import { chartDay } from '../../creator/creatorWords';
import { useScene } from '../useMotion';
import { PhoneNav } from './PhoneNav';
import { PhoneTopBar } from './PhoneTopBar';

const FIGURES = [
  { key: 'followers', value: 18400, decimals: 0, unit: '' },
  { key: 'reach', value: 142000, decimals: 0, unit: '' },
  { key: 'interaction', value: 6.4, decimals: 1, unit: ' %' },
] as const;

// The views of fourteen days, drawn from left to right over a scale that goes
// up to the first of these marks.
const MARKS = [3000, 2250, 1500, 750, 0];
const VIEWS = [
  900, 1160, 1420, 1680, 1460, 1720, 1980, 2240, 2020, 2280, 2540, 2800, 2580,
  2840,
];
const DAY_MS = 86_400_000;
// How many days ago each date under the line is. The names of some months
// leave no room for one every two days.
const DATES = [13, 11, 9, 7, 5, 3, 0];
const FEWER_DATES = [13, 10, 7, 4, 0];
const isWide = (date: string) => date.length > 6 || /m/i.test(date);
// Where the chart of the app puts things, in points: its card is 292 wide
// inside, and the plot leaves room for the marks and the dates.
const PLOT = { left: 44, top: 8, width: 240, height: 170 };
const STEP = PLOT.width / (VIEWS.length - 1);
const across = (day: number) => PLOT.left + day * STEP;
const down = (views: number) => PLOT.top + PLOT.height * (1 - views / MARKS[0]);
const HEIGHTS = VIEWS.map(down);

// How steep the line is on each day, so that it has no corners and never goes
// over a point.
const rise = (day: number) => HEIGHTS[day + 1] - HEIGHTS[day];
const inside = HEIGHTS.map((_, day) => {
  if (day === 0 || day === HEIGHTS.length - 1) return 0;
  const [before, after] = [rise(day - 1), rise(day)];
  const least = Math.min(
    Math.abs(before),
    Math.abs(after),
    Math.abs(before + after) / 4,
  );
  return (Math.sign(before) + Math.sign(after)) * least;
});
const last = HEIGHTS.length - 1;
const SLOPES = inside.map((slope, day) => {
  if (day === 0) return (3 * rise(0) - inside[1]) / 2;
  if (day === last) return (3 * rise(last - 1) - inside[last - 1]) / 2;
  return slope;
});
const LINE = HEIGHTS.map((y, day) => {
  if (day === 0) return `M${across(0)} ${y}`;
  return [
    `C${across(day - 1) + STEP / 3} ${HEIGHTS[day - 1] + SLOPES[day - 1] / 3}`,
    `${across(day) - STEP / 3} ${y - SLOPES[day] / 3}`,
    `${across(day)} ${y}`,
  ].join(' ');
}).join(' ');

function scene(timeline: gsap.core.Timeline, root: HTMLElement) {
  for (const figure of root.querySelectorAll<HTMLElement>('[data-value]')) {
    const { value, decimals, unit, language } = figure.dataset;
    const digits = Number(decimals);
    // From a little less, as figures that go on growing.
    const shown = { value: Number(value) * 0.95 };
    timeline.to(
      shown,
      {
        value: Number(value),
        duration: 1.6,
        ease: 'power2.out',
        onUpdate: () => {
          figure.textContent = `${formatNumber(Number(shown.value.toFixed(digits)), language ?? 'es')}${unit}`;
        },
      },
      0.2,
    );
  }
  // Most of the chart is there from the start; the last days are drawn.
  timeline
    .fromTo(
      '[data-m=days]',
      { attr: { width: across(9) } },
      { attr: { width: 292 }, duration: 1.8, ease: 'power1.inOut' },
      0.2,
    )
    // Time to read it before it starts again.
    .to({}, { duration: 3.5 });
}

/** Creator Studio: the figures of a creator and how the views go. */
export function LandingCreatorScreen({ playing }: { playing: boolean }) {
  const { t, i18n } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, scene);
  const language = i18n.language;
  const dates = (days: number[]) =>
    days.map((ago) => ({
      ago,
      date: chartDay(
        new Date(Date.now() - ago * DAY_MS).toISOString(),
        false,
        language,
      ),
    }));
  const often = dates(DATES);
  const shownDates = often.some(({ date }) => isWide(date))
    ? dates(FEWER_DATES)
    : often;

  return (
    <div ref={root} className="absolute inset-0 flex flex-col bg-surface-base">
      <PhoneTopBar />
      <div className="px-8 pt-2 text-white">
        <div className="mb-4 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white/80">
            <Menu className="h-5 w-5" />
          </span>
          <span className="text-xl font-semibold tracking-tight">
            {t('creator.nav.overview')}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {FIGURES.map(({ key, value, decimals, unit }) => (
            <div
              key={key}
              className="rounded-xl border border-white/8 phone-panel p-4"
            >
              <p className="text-xs text-white/60">
                {t(`creator.overview.${key}`)}
              </p>
              <p
                data-value={value}
                data-decimals={decimals}
                data-unit={unit}
                data-language={language}
                className="mt-1 text-2xl font-semibold tabular-nums tracking-tight"
              >
                {`${formatNumber(value, language)}${unit}`}
              </p>
              <p className="mt-1 text-xs leading-snug text-white/60">
                {key === 'followers'
                  ? t('creator.overview.followers_change', { value: '+12' })
                  : t(`creator.overview.${key}_hint`)}
              </p>
            </div>
          ))}
        </div>

        <p className="mb-3 mt-8 flex h-11 items-center text-base font-semibold tracking-tight">
          {t('creator.overview.views_title')}
        </p>
        <div className="rounded-xl border border-white/8 phone-panel p-4">
          <svg
            viewBox="0 0 292 208"
            className="block w-full"
            fontSize="11"
            fill="#fff"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="landing-views" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--brand-primary)"
                  stopOpacity="0.3"
                />
                <stop
                  offset="95%"
                  stopColor="var(--brand-primary)"
                  stopOpacity="0"
                />
              </linearGradient>
            </defs>
            {MARKS.map((mark) => (
              <g key={mark}>
                <path
                  d={`M${PLOT.left} ${down(mark)}h${PLOT.width}`}
                  stroke="#fff"
                  strokeOpacity="0.05"
                  strokeDasharray="3 3"
                />
                <text
                  x={PLOT.left - 8}
                  y={down(mark)}
                  dy="0.355em"
                  textAnchor="end"
                >
                  {mark}
                </text>
              </g>
            ))}
            {shownDates.map(({ ago, date }) => (
              <text
                key={ago}
                // The last date ends where the chart does.
                x={ago === 0 ? 292 : across(last - ago)}
                y={PLOT.top + PLOT.height + 16}
                dy="0.71em"
                textAnchor={ago === 0 ? 'end' : 'middle'}
              >
                {date}
              </text>
            ))}
            <clipPath id="landing-days">
              <rect data-m="days" width="292" height="208" />
            </clipPath>
            <g clipPath="url(#landing-days)">
              <path
                d={`${LINE}V${down(0)}H${PLOT.left}Z`}
                fill="url(#landing-views)"
              />
              <path
                d={LINE}
                fill="none"
                stroke="var(--brand-primary)"
                strokeWidth="2"
              />
            </g>
          </svg>
        </div>
        <p className="mt-8 flex h-11 items-center text-base font-semibold tracking-tight">
          {t('creator.overview.latest_posts')}
        </p>
      </div>
      <PhoneNav />
    </div>
  );
}
