// The preview cards the server draws for links to CircleSfera, the same
// addresses the pages it serves to link previews name. A stored file needs
// a session, so a page never names one as its preview image.
export const OG_IMAGE_BASE = 'https://circlesfera.com/api/v1/og-image';

export function postPreviewImage(postId: string): string {
  return `${OG_IMAGE_BASE}/post/${encodeURIComponent(postId)}`;
}

export function profilePreviewImage(username: string): string {
  return `${OG_IMAGE_BASE}/profile/${encodeURIComponent(username)}`;
}
