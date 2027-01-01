import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { adminApi, type StayedShare } from '../../services/admin.service';
import { formatNumber } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import { Button } from '../ui';

const LOOKS = ['after1', 'after7', 'after30'] as const;

/**
 * Of those who joined each week, how many were still here a day, a week and
 * a month later, and how many have a plan now.
 */
export function WhoStays() {
  const { t, i18n } = useTranslation();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: queryKeys.admin('stats', 'who-stays'),
    queryFn: () => adminApi.getWhoStays().then((res) => res.data),
  });
  const number = (value: number) => formatNumber(value, i18n.language) ?? '0';
  const share = (stayed: StayedShare | null) =>
    stayed
      ? (stayed.active / stayed.counted).toLocaleString(i18n.language, {
          style: 'percent',
          maximumFractionDigits: 0,
        })
      : '–';

  if (!data && !isError) return null;
  return (
    <section className="glass-panel mx-auto w-full max-w-xl rounded-lg p-2.5 sm:p-3">
      <h3 className="text-sm font-semibold text-white">
        {t('admin.stats.stays.title')}
      </h3>
      {!data ? (
        <>
          <p className="mt-1 text-sm text-white/80">
            {t('admin.stats.stays.failed')}
          </p>
          <Button
            type="button"
            variant="secondary"
            className="mt-2"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {t('admin.stats.stays.retry')}
          </Button>
        </>
      ) : data.weeks.length === 0 ? (
        <p className="mt-1 text-sm text-white/80">
          {t('admin.stats.stays.nobody')}
        </p>
      ) : (
        <>
          <p className="text-xs text-white/60">
            {t('admin.stats.stays.explained')}
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-xs text-white/60">
                  <th scope="col" className="py-2 text-left font-semibold">
                    {t('admin.stats.stays.week')}
                  </th>
                  <th
                    scope="col"
                    className="py-2 pl-2 text-right font-semibold"
                  >
                    {t('admin.stats.stays.people')}
                  </th>
                  {LOOKS.map((look) => (
                    <th
                      key={look}
                      scope="col"
                      className="py-2 pl-2 text-right font-semibold"
                    >
                      {t(`admin.stats.stays.${look}`)}
                    </th>
                  ))}
                  <th
                    scope="col"
                    className="py-2 pl-2 text-right font-semibold"
                  >
                    {t('admin.stats.stays.subscribed')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 border-t border-white/5 text-white">
                <tr className="font-semibold">
                  <th scope="row" className="py-2 text-left font-semibold">
                    {t('admin.stats.stays.all')}
                  </th>
                  <td className="py-2 pl-2 text-right">
                    {number(sum(data.weeks.map((week) => week.people)))}
                  </td>
                  {LOOKS.map((look) => (
                    <td key={look} className="py-2 pl-2 text-right">
                      {share(data.all[look])}
                    </td>
                  ))}
                  <td className="py-2 pl-2 text-right">
                    {number(sum(data.weeks.map((week) => week.subscribed)))}
                  </td>
                </tr>
                {data.weeks.map((week) => (
                  <tr key={week.week}>
                    <th
                      scope="row"
                      className="py-2 text-left font-medium text-white/80"
                    >
                      {new Date(week.week).toLocaleDateString(i18n.language, {
                        day: 'numeric',
                        month: 'short',
                        timeZone: 'UTC',
                      })}
                    </th>
                    {week.people === null ? (
                      <td
                        colSpan={5}
                        className="py-2 pl-2 text-right text-white/60"
                      >
                        {t('admin.stats.stays.too_few', {
                          count: data.smallest,
                        })}
                      </td>
                    ) : (
                      <>
                        <td className="py-2 pl-2 text-right">
                          {number(week.people)}
                        </td>
                        {LOOKS.map((look) => (
                          <td key={look} className="py-2 pl-2 text-right">
                            {share(week[look])}
                          </td>
                        ))}
                        <td className="py-2 pl-2 text-right">
                          {number(week.subscribed ?? 0)}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

const sum = (values: Array<number | null>) =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);
