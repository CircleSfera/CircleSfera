import type { AdRetentionGroup } from '@circlesfera/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { adminApi } from '../../services/admin.service';
import { formatNumber } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';

// Whether ads make people leave: how many came back a month later of those who
// are shown ads and of those who are not.
export default function AdRetentionResults() {
  const { t, i18n } = useTranslation();
  const { data, isError } = useQuery({
    queryKey: queryKeys.admin('ad-retention'),
    queryFn: () => adminApi.getAdRetention().then((res) => res.data),
  });
  const number = (value: number) => formatNumber(value, i18n.language) ?? '0';
  const percent = (value: number) =>
    value.toLocaleString(i18n.language, { maximumFractionDigits: 1 });

  const line = ({ people, counted, cameBack }: AdRetentionGroup) =>
    counted === 0
      ? t('admin.experiments.retention.waiting', {
          count: people,
          formatted: number(people),
        })
      : t('admin.experiments.retention.came_back', {
          percent: percent((cameBack / counted) * 100),
          cameBack: number(cameBack),
          counted: number(counted),
        });

  const verdict = () => {
    if (!data?.difference) return t('admin.experiments.retention.too_few');
    const { points, low, high } = data.difference;
    if (low <= 0 && high >= 0) {
      return t('admin.experiments.retention.no_difference', {
        from: percent(low),
        to: percent(high),
      });
    }
    const [from, to] = [Math.abs(low), Math.abs(high)].sort((a, b) => a - b);
    return t(
      points < 0
        ? 'admin.experiments.retention.fewer'
        : 'admin.experiments.retention.more',
      {
        points: percent(Math.abs(points)),
        from: percent(from),
        to: percent(to),
      },
    );
  };

  if (isError) {
    return (
      <p className="text-xs text-white/60">
        {t('admin.experiments.retention.failed')}
      </p>
    );
  }
  if (!data) return null;
  return (
    <dl className="space-y-2 border-t border-white/10 pt-3 text-xs">
      {(['withAds', 'withoutAds'] as const).map((group) => (
        <div
          key={group}
          className="flex flex-wrap justify-between gap-x-3 sm:justify-start"
        >
          <dt className="text-white/60 sm:w-24">
            {t(`admin.experiments.retention.${group}`)}
          </dt>
          <dd className="text-white tabular-nums">{line(data[group])}</dd>
        </div>
      ))}
      <div>
        <dt className="sr-only">{t('admin.experiments.retention.verdict')}</dt>
        <dd className="text-white/80 leading-relaxed">{verdict()}</dd>
      </div>
    </dl>
  );
}
