import { useQuery } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router-dom';
import SEO from '../components/common/SEO';
import PostDetailView from '../components/post/PostDetailView';
import { commentsApi, postsApi } from '../services';
import { postPreviewImage } from '../utils/previewImage';
import { queryKeys } from '../utils/queryKeys';

export default function PostDetail() {
  const { id } = useParams<{ id: string }>();

  const { data: post, isLoading } = useQuery({
    queryKey: queryKeys.post(id),
    queryFn: () => postsApi.getById(id!),
    enabled: !!id,
  });

  const { data: comments } = useQuery({
    queryKey: queryKeys.comments(id),
    queryFn: () => commentsApi.getByPost(id!),
    enabled: !!id,
  });

  if (isLoading || !post) {
    return (
      <div className="min-h-dvh flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-purple-500" />
      </div>
    );
  }

  if (post.data.type === 'FRAME') {
    return <Navigate to={`/frames?post=${id}`} replace />;
  }

  // On desktop the card sits in the middle of the window: the top padding
  // matches the space the layout and the card leave below it.
  return (
    <div className="min-h-dvh py-3 relative md:min-h-[calc(100dvh-4.5rem)] md:pt-22 md:pb-0 md:flex md:flex-col md:justify-center">
      <SEO
        title={`Post de @${post.data.profile?.username || 'Usuario'}`}
        description={
          post.data.caption || 'Mira esta publicación en CircleSfera'
        }
        ogImage={postPreviewImage(post.data.id)}
        ogType="article"
      />
      <div className="w-full mx-auto px-2 md:px-4 relative z-10">
        <PostDetailView
          post={post.data}
          comments={comments?.data.data || []}
          priority
        />
      </div>
    </div>
  );
}
