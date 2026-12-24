import { useState } from 'react';
import type { Post } from '../../types';
import { libraryTrackUrl } from '../../utils/libraryAudio';
import Carousel from '../Carousel';
import SensitiveCover, { SENSITIVE_BLUR } from './SensitiveCover';

interface PostMediaProps {
  post: Post;
  className?: string;
  /** Feed Post shell — Instagram preferred portrait slot is 4:5 (vertical). */
  aspectRatio?: string;
  objectFit?: 'cover' | 'contain';
  priority?: boolean;
}

export default function PostMedia({
  post,
  className = '',
  aspectRatio = 'aspect-4/5',
  objectFit = 'cover',
  priority = false,
}: PostMediaProps) {
  // The setting promises a blur "until you click": the person lifts it, for
  // this post, by pressing on it.
  const [revealed, setRevealed] = useState(false);
  const isBlurred = !!post.shouldBlurSensitive && !revealed;

  if (!post.media || post.media.length === 0) {
    return null;
  }

  const isFullHeight = className.includes('h-full');
  const hasTransparentBg = className.includes('bg-transparent');
  const bgClass = hasTransparentBg ? '' : 'bg-black';
  const finalAspectRatio = isFullHeight
    ? `${aspectRatio} aspect-auto`
    : aspectRatio;

  return (
    <div
      className={`relative w-full ${bgClass} overflow-hidden group flex items-center justify-center ${className}`}
    >
      <div
        className={`w-full ${isFullHeight ? 'h-full' : ''} ${
          isBlurred ? SENSITIVE_BLUR : ''
        }`}
      >
        <Carousel
          media={post.media.map((m) => ({
            ...m,
            standardUrl: m.standardUrl || undefined,
            thumbnailUrl: m.thumbnailUrl || undefined,
            filter: m.filter || undefined,
          }))}
          aspectRatio={finalAspectRatio}
          className={`${isFullHeight ? 'h-full' : ''} ${hasTransparentBg ? 'bg-transparent!' : ''}`.trim()}
          objectFit={objectFit}
          priority={priority}
          libraryAudioUrl={libraryTrackUrl(post)}
          libraryAudioStartMs={post.audioStartMs ?? 0}
        />
      </div>
      {isBlurred && <SensitiveCover onReveal={() => setRevealed(true)} />}
    </div>
  );
}
