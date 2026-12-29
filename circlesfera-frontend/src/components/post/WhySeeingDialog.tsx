import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { type PostWhyPlace, postsApi } from '../../services/posts.service';
import { useAuthStore } from '../../stores/authStore';
import type { Post } from '../../types';
import { Button } from '../ui';
import { Dialog } from '../ui/Dialog';
import { SayNo } from './SayNo';
import { WhyReasons } from './WhyReasons';

interface Props {
  post: Post;
  /** Where it was seen, when that place orders posts in its own way. */
  place?: PostWhyPlace;
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Why a post or a Frame is shown to the viewer: the reasons the server finds
 * true for them, in words, how recommendations work in general, and the
 * buttons to say no to more like it. The app never guesses a reason.
 */
export default function WhySeeingDialog({
  post,
  place,
  isOpen,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['post-why', post.id, place],
    queryFn: () => postsApi.getWhy(post.id, place).then((res) => res.data),
    enabled: isOpen,
    staleTime: 0,
  });
  // What a Profile sets aside is its owner's: a team member cannot change it.
  const canSayNo = useAuthStore((state) => !state.profile?.memberRole);
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('post.why_seeing.title')}
    >
      <div className="space-y-4 text-sm text-white/80 leading-relaxed">
        {isLoading ? (
          <div className="space-y-3" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-11 rounded-xl bg-white/5 animate-pulse"
              />
            ))}
          </div>
        ) : isError || !data ? (
          <div className="space-y-3">
            <p>{t('post.why_seeing.load_failed')}</p>
            <Button
              variant="secondary"
              onClick={() => void refetch()}
              className="button-alone"
            >
              {t('post.why_seeing.retry')}
            </Button>
          </div>
        ) : (
          <>
            {data.reasons.length > 0 ? (
              <>
                <p className="text-white/60">{t('post.why_seeing.intro')}</p>
                <WhyReasons reasons={data.reasons} />
              </>
            ) : (
              <p>{t('post.why_seeing.none')}</p>
            )}
            <p className="text-white/60">{t('post.why_seeing.how')}</p>
            <Link
              to="/help/how-your-feed-works"
              onClick={onClose}
              className="inline-flex min-h-11 items-center font-semibold text-brand-primary-text underline underline-offset-2"
            >
              {t('post.why_seeing.how_link')}
            </Link>
            {canSayNo && !data.reasons.some(({ code }) => code === 'own') && (
              <SayNo post={post} onDone={onClose} />
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
