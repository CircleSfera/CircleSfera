import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { likesApi } from '../services';
import { queryKeys } from '../utils/queryKeys';
import { HeartIcon } from './HeartIcon';

interface LikeButtonProps {
  postId: string;
  onToggle?: (liked: boolean) => void;
  iconClassName?: string;
  className?: string;
}

export default function LikeButton({
  postId,
  onToggle,
  iconClassName = 'w-5 h-5',
  className = '',
}: LikeButtonProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // The like lives in the shared query, not in this button: a like given
  // elsewhere on the screen (two taps on a frame) shows here too.
  const likeKey = queryKeys.like(postId);
  type LikeCheck = Awaited<ReturnType<typeof likesApi.check>>;

  const { data } = useQuery({
    queryKey: likeKey,
    queryFn: () => likesApi.check(postId),
  });

  const likeMutation = useMutation({
    mutationFn: (id: string) => likesApi.toggle(id),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: likeKey });
      const previousLike = queryClient.getQueryData<LikeCheck>(likeKey);

      const currentLiked = previousLike?.data?.liked || false;
      const newLiked = !currentLiked;

      queryClient.setQueryData<LikeCheck>(
        likeKey,
        (old) => ({ ...old, data: { liked: newLiked } }) as LikeCheck,
      );
      onToggle?.(newLiked);

      return { previousLike, currentLiked };
    },
    onError: (err, variables, context) => {
      console.error('Failed to toggle like:', err, 'for post:', variables);
      if (context) {
        queryClient.setQueryData(likeKey, context.previousLike);
        onToggle?.(context.currentLiked);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: likeKey });
      queryClient.invalidateQueries({ queryKey: queryKeys.feed() });
      queryClient.invalidateQueries({ queryKey: queryKeys.post(postId) });
    },
  });

  const handleLike = async () => {
    if (Capacitor.isNativePlatform()) {
      await Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
    } else if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(50);
    }
    likeMutation.mutate(postId);
  };

  const liked = data?.data?.liked || false;

  return (
    <motion.button
      type="button"
      onClick={handleLike}
      className={`relative inline-flex items-center justify-center transition-colors focus:outline-none bg-transparent border-none ${className}`}
      aria-label={liked ? t('post.actions.unlike') : t('post.actions.like')}
      data-testid="like-button"
      data-liked={String(liked)}
      whileHover={{ scale: 1.1 }}
      whileTap={{ scale: 0.9 }}
    >
      <AnimatePresence>
        {liked && (
          <motion.div
            key="glow"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: [0, 1, 0], scale: [0.5, 1.5, 2] }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.5, ease: 'easeOut' }}
            className="absolute inset-0 bg-red-500/30 rounded-full blur-md"
          />
        )}
      </AnimatePresence>
      <motion.div
        animate={
          liked
            ? {
                scale: [1, 1.3, 1],
                rotate: [0, -10, 10, 0],
              }
            : { scale: 1, rotate: 0 }
        }
        transition={{
          type: 'spring',
          stiffness: 400,
          damping: 15,
        }}
        className="relative z-10 flex items-center justify-center"
      >
        <HeartIcon liked={liked} className={iconClassName} />
      </motion.div>
    </motion.button>
  );
}
