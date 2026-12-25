export interface User {
  id: string;
  email: string;
  createdAt: Date | string;
  isOnline?: boolean;
  lastSeenAt?: Date | string | null;
  providerAccountId?: string | null;
}

export interface Profile {
  id: string;
  userId: string;
  username: string;
  fullName: string | null;
  bio: string | null;
  avatar: string | null;
  standardUrl: string | null;
  thumbnailUrl: string | null;
  website: string | null;
  location?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  verificationLevel?: 'BASIC' | 'VERIFIED' | 'BUSINESS' | 'ELITE';
  accountType?: 'PERSONAL' | 'CREATOR' | 'BUSINESS';
  // How a Business Profile presents itself. Others receive them only while
  // the Profile is a Business; empty otherwise.
  businessCategory?: string | null;
  creatorCategory?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  businessPlace?: BusinessPlace | null;
}

/** The place of a Business Profile's address; it opens the place's page. */
export interface BusinessPlace {
  id: string;
  name: string;
  fullName?: string | null;
  latitude: number;
  longitude: number;
}

export interface ProfileWithUser extends Profile {
  user?: {
    id: string;
    // Only present on the authenticated user's own profile; the API never
    // returns another account's email.
    email?: string;
    role?: string;
    createdAt: Date | string;
  };
  _count?: {
    posts: number;
    followers: number;
    following: number;
  };
}

export interface Audio {
  id: string;
  title: string;
  artist: string;
  url: string;
  thumbnailUrl?: string;
  duration: number;
}

export interface Place {
  id: string;
  mapboxId: string;
  name: string;
  fullName?: string | null;
  latitude: number;
  longitude: number;
  country?: string | null;
  region?: string | null;
  locality?: string | null;
}

/** The names of a place in one language of the app. */
export interface PlaceTranslationInput {
  locale: 'en' | 'es';
  name: string;
  fullName?: string;
  country?: string;
  region?: string;
  locality?: string;
}

export interface PlaceInput {
  mapboxId: string;
  name: string;
  fullName?: string;
  latitude: number;
  longitude: number;
  country?: string;
  region?: string;
  locality?: string;
  /**
   * The same names in each language the map provider gave them in, at most
   * one entry per language. A place is shown to each person in their own.
   */
  translations?: PlaceTranslationInput[];
}

/** Creator preview on a discovery-map place pin. */
export interface PlaceMapCreator {
  id: string;
  username: string;
  avatar: string | null;
}

/** Place aggregate for Explore discovery map (content-backed). */
export interface PlaceMapPin {
  id: string;
  mapboxId: string;
  name: string;
  fullName?: string | null;
  latitude: number;
  longitude: number;
  country?: string | null;
  region?: string | null;
  locality?: string | null;
  postCount: number;
  previewMedia: string[];
  creators: PlaceMapCreator[];
  latestPostId?: string | null;
  markerImageUrl?: string | null;
}

export interface PlaceDetail extends Place {
  postCount: number;
}

export interface PostMedia {
  id: string;
  url: string;
  standardUrl?: string | null;
  thumbnailUrl?: string | null;
  type: string;
  filter?: string | null;
  order: number;
}

/** One Profile's Follow towards another: none, asked for, or accepted. */
export type FollowState = 'NONE' | 'PENDING' | 'ACCEPTED';

export interface Post {
  id: string;
  profileId: string;
  caption: string | null;
  media: PostMedia[];
  type?: string;
  location?: string | null;
  // Chosen by the author, at creation and at any time after.
  turnOffComments?: boolean;
  hideLikes?: boolean;

  audioId?: string | null;
  /** Offset into attached track (ms). Clip window = media duration at playback. */
  audioStartMs?: number | null;
  /** The song is mixed into the video: play the video's own sound, not the song. */
  audioInVideo?: boolean;
  /**
   * The template others may use, offered from this Frame. Its author also
   * sees whether it is on.
   */
  studioTemplate?: { id: string; uses: number; isPublic?: boolean } | null;
  /** The credit of the template this post was made with. */
  madeWithTemplate?: { postId: string; username: string } | null;
  audio?: Audio | null;
  placeId?: string | null;
  place?: Place | null;

  createdAt: Date | string;
  updatedAt: Date | string;
  profile: ProfileWithUser;
  /**
   * The Profile that co-authors it, once it accepted the invitation, with
   * when it pinned the post on its own profile (null if it did not).
   */
  collaborator?: (ProfileWithUser & { pinnedAt?: Date | string | null }) | null;
  _count: {
    // null when its author hid the like count from everyone else.
    likes: number | null;
    comments: number;
  };
  isLiked?: boolean;
  /**
   * The viewer's Follow towards its author, on the Frames and on a post read
   * alone. Left out on the viewer's own posts.
   */
  followStatus?: FollowState;
}

export interface Comment {
  id: string;
  postId: string;
  profileId: string;
  content: string;
  url?: string | null;
  standardUrl?: string | null;
  thumbnailUrl?: string | null;
  mediaType?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  isEdited?: boolean;
  // When the author of the post pinned it; it is then shown first.
  pinnedAt?: Date | string | null;
  // Only on the post author's list of hidden comments: why each is hidden.
  hiddenByWords?: boolean;
  awaitingApproval?: boolean;
  profile: ProfileWithUser;
  parentId?: string | null;
  replies?: Comment[];
  likes?: { profileId: string }[];
  _count?: {
    replies: number;
    likes: number;
  };
}

export interface Story {
  id: string;
  profileId: string;
  url: string;
  standardUrl?: string | null;
  thumbnailUrl?: string | null;
  mediaType: string;
  /** The painted layer of a video story while it waits to be joined. */
  overlayUrl?: string | null;
  filter?: string;
  expiresAt: Date | string;
  createdAt: Date | string;
  profile: ProfileWithUser;
  isCloseFriendsOnly?: boolean | null;
  audioId?: string | null;
  /** Offset into attached track (ms). Clip window = media duration at playback. */
  audioStartMs?: number | null;
  audio?: Audio | null;
  location?: string | null;
  placeId?: string | null;
  place?: Place | null;
  isViewed?: boolean;
  _count?: {
    views: number;
    reactions?: number;
  };
}

export interface Collection {
  id: string;
  profileId: string;
  name: string;
  description?: string | null;
  coverUrl?: string;
  standardUrl?: string;
  thumbnailUrl?: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  _count?: {
    bookmarks: number;
  };
}

// What a chat message is: one a member wrote, or a notice from the app about
// the group. A notice names its subject as the sender, has empty content and
// is written out by each reader in their own language.
export type MessageKind = 'USER' | 'ADMIN_GRANTED';

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  // Absent on messages from before notices existed; those are USER.
  kind?: MessageKind;
  url?: string;
  standardUrl?: string;
  thumbnailUrl?: string;
  mediaType?: string;
  postId?: string;
  replyToId?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  isDeleted?: boolean;
  isEdited?: boolean;
  // A copy someone forwarded from another chat; it names no one behind it.
  isForwarded?: boolean;
  sender?: ProfileWithUser;
}

export interface Participant {
  id: string;
  profileId: string;
  isAdmin?: boolean;
  hasAccepted?: boolean;
  lastReadAt?: Date | string;
  profile: ProfileWithUser;
}

export interface Conversation {
  id: string;
  updatedAt: Date | string;
  isGroup: boolean;
  name?: string | null;
  participants: Participant[];
  messages: Message[];
  // The viewer's own choices for the chat, never another member's: until
  // when it is muted (no push; far in the future for "always", null when
  // not muted) and when they pinned it at the top of their inbox.
  mutedUntil?: Date | string | null;
  pinnedAt?: Date | string | null;
}

export interface Notification {
  id: string;
  recipientId: string;
  senderId: string | null;
  type: string;
  content: string;
  read: boolean;
  createdAt: Date | string;
  postId?: string;
  commentId?: string;
  // What the notice is about when it is not a post, e.g. 'profile_strike'
  // with the strike id for a moderation notice.
  targetType?: string | null;
  targetId?: string | null;
  // On a notice of removed content ('post_removed', 'story_removed',
  // 'comment_removed', 'live_removed'): whether it can still be appealed from there. Only a
  // post can be; the appeal is checked again when it is filed.
  appealable?: boolean;
  sender: ProfileWithUser | null;
  // A row that groups likes of a post (or comment likes on it) or new
  // followers: the sender before the latest (left out across a block), and
  // how many besides the latest. Absent or 0 for a single notice.
  previousSenderId?: string | null;
  previousSender?: ProfileWithUser | null;
  othersCount?: number;
}

export interface SearchResult {
  users: Array<ProfileWithUser>;
  hashtags: Array<{
    id: string;
    tag: string;
    postCount: number;
  }>;
  semanticPosts?: Post[];
  semanticProfiles?: Array<
    Profile & {
      user?: {
        id: string;
        verificationLevel?: string;
        accountType?: string;
      };
      similarityScore?: number;
    }
  >;
}

export interface Report {
  id: string;
  reporterId: string;
  targetType: 'USER' | 'POST' | 'STORY' | 'COMMENT' | 'MESSAGE';
  targetId: string;
  reason: string;
  details?: string | null;
  status: 'PENDING' | 'REVIEWING' | 'RESOLVED' | 'REJECTED';
  createdAt: Date | string;
  updatedAt: Date | string;
  reporter?: ProfileWithUser;
}

export interface Purchase {
  id: string;
  buyerId: string;
  sellerId: string;
  targetType: string;
  targetId: string;
  amount: number;
  currency: string;
  taxAmount: number;
  netAmount: number;
  status: 'PENDING' | 'COMPLETED' | 'CANCELLED';
  provider: string;
  externalSessionId?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  seller?: ProfileWithUser;
  buyer?: ProfileWithUser;
}

/**
 * Why a person is suggested, as a code the app translates. One ranking today:
 * the most followed Profiles the viewer does not follow yet.
 */
export const SUGGESTION_REASONS = ['MOST_FOLLOWED'] as const;
/** How many people a list of suggestions asks for, at most. */
export const SUGGESTIONS_MAX = 30;
/** How many people a short list of suggestions shows. */
export const SUGGESTIONS_SHORT = 10;
export type SuggestionReason = (typeof SUGGESTION_REASONS)[number];

export interface SuggestedUser {
  id: string;
  username: string;
  fullName: string | null;
  avatar: string | null;
  bio: string | null;
  followersCount: number;
  reason: SuggestionReason;
  verificationLevel?: 'BASIC' | 'VERIFIED' | 'BUSINESS' | 'ELITE';
}
