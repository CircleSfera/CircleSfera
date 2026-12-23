import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import SEO from '../components/common/SEO';
import { buttonLook } from '../components/ui/buttonLook';

export default function NotFound() {
  const { t } = useTranslation();

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-4 text-center">
      <SEO
        title={t('notFound.title')}
        description={t('notFound.description')}
        noIndex
      />
      <p className="text-6xl font-bold text-white/20 mb-4">404</p>
      <h1 className="text-2xl font-semibold text-white mb-2">
        {t('notFound.title')}
      </h1>
      <p className="text-zinc-400 mb-8 max-w-sm">{t('notFound.description')}</p>
      <Link to="/" className={buttonLook('secondary')}>
        {t('common.back_home')}
      </Link>
    </div>
  );
}
