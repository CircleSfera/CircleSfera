import type { BusinessCategory } from '../constants/business-profile.js';
import type { CreatorCategory } from '../constants/creator-profile.js';
import type { StoryLengthHours } from '../constants/stories.js';
import type { PlaceInput } from '../models/index.js';

export interface RegisterDto {
  email: string;
  password: string;
  username: string;
  fullName?: string;
  // ISO date string (YYYY-MM-DD). Required; must be 16+.
  dateOfBirth: string;
  captchaToken?: string;
  visitorId?: string;
  // The token of the personal link sent to someone of the Waitlist.
  invitationToken?: string;
  // App language at sign-up ('en' or 'es'), for the account's emails.
  locale?: 'en' | 'es';
  // False when the person says no to the newsletter at sign-up.
  newsletter?: boolean;
  // The notice of the legal texts the app shows (LEGAL_NOTICE_SEEN): which
  // texts the person accepted. An old app does not say.
  legalNotice?: string;
}

export interface LoginDto {
  identifier: string;
  password: string;
  // The second step: a code of the authenticator app or, without it, one of
  // the recovery codes.
  twoFactorCode?: string;
  recoveryCode?: string;
  captchaToken?: string;
  visitorId?: string;
}

export interface UpdateProfileDto {
  fullName?: string;
  username?: string;
  bio?: string;
  avatar?: string;
  website?: string | null;
  isPrivate?: boolean;
  accountType?: 'PERSONAL' | 'CREATOR' | 'BUSINESS';
  // Colour of the Profile page, from the closed list; null = the default.
  accentColor?: string | null;
  // How a Business Profile presents itself; null removes each one.
  creatorCategory?: CreatorCategory | null;
  businessCategory?: BusinessCategory | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  businessPlace?: PlaceInput | null;
}

export interface CreatePostDto {
  caption?: string;
  type?: 'POST' | 'FRAME';
  location?: string;
  placeId?: string;
  place?: {
    mapboxId: string;
    name: string;
    fullName?: string;
    latitude: number;
    longitude: number;
    country?: string;
    region?: string;
    locality?: string;
  };
  hideLikes?: boolean;
  turnOffComments?: boolean;
  media?: Array<{
    url: string;
    type: string;
    filter?: string;
    altText?: string;
  }>;
  audioId?: string;
  audioStartMs?: number;
  /** The song is mixed into the video (made in the Edits Studio). */
  audioInVideo?: boolean;
  /** The Edits Studio template the post was made with, for its credit. */
  templateId?: string;
  tags?: Array<{ profileId: string; x: number; y: number }>;
}

export interface CreateCommentDto {
  content: string;
  parentId?: string;
  url?: string;
  mediaType?: string;
}

export interface CreateStoryDto {
  url: string;
  mediaType?: string;
  /** The painted layer of a video story, joined to its video by the server. */
  overlayUrl?: string;
  isCloseFriendsOnly?: boolean;
  /** Hours it is shown; a day when not given. Longer needs a plan. */
  lastsHours?: StoryLengthHours;
  audioId?: string;
  audioStartMs?: number;
  location?: string;
  placeId?: string;
  place?: {
    mapboxId: string;
    name: string;
    fullName?: string;
    latitude: number;
    longitude: number;
    country?: string;
    region?: string;
    locality?: string;
  };
  /** The stickers of the story, up to ten. */
  stickers?: StoryStickerInput[];
}

/** The kinds of sticker a story can carry. */
export type StoryStickerKind =
  | 'POLL'
  | 'QUESTION'
  | 'QUIZ'
  | 'SLIDER'
  | 'MENTION'
  | 'LOCATION'
  | 'HASHTAG'
  | 'COUNTDOWN'
  | 'LINK'
  | 'MUSIC'
  // A card of a post or Frame shared to the story.
  | 'POST';

/**
 * A sticker sent with a new story: what it holds, checked by the server for
 * its kind, and where it sits (centre as a share of the story's width and
 * height from its middle, scale, angle in degrees).
 */
export interface StoryStickerInput {
  kind: StoryStickerKind;
  settings: Record<string, unknown>;
  x: number;
  y: number;
  scale: number;
  rotation: number;
}

export interface PlatformPlanDto {
  id: string;
  name: string;
  description: string | null;
  // Integer cents — source of truth.
  priceCents: number;
  yearlyPriceCents?: number | null;
  currency: string;
  interval: string;
  features: string[];
  stripePriceId: string;
  // What the plan gives and to whom, as the plan catalog sets it: the badge
  // level, the type of Profile it is for (null: any), and whether it is an
  // add-on held beside a plan. Never read from the plan's name.
  badge: 'BASIC' | 'VERIFIED' | 'ELITE' | 'BUSINESS';
  forAccountType: 'PERSONAL' | 'CREATOR' | 'BUSINESS' | null;
  addOn: boolean;
}

/**
 * The details of a company verification application of a Business Profile.
 * In a member state of the European Union the VAT number goes in `taxId`
 * (with or without its prefix); elsewhere the tax or registration number goes
 * in `registrationNumber`, with the day the registry document was issued.
 */
export interface CompanyDetailsDto {
  kind: 'COMPANY' | 'SOLE_TRADER';
  legalName: string;
  /** ISO 3166-1 alpha-2; Spain when left out. */
  country?: string;
  taxId?: string | null;
  registrationNumber?: string | null;
  /** YYYY-MM-DD. Required outside the European Union. */
  registryDocumentIssuedOn?: string | null;
  domain?: string | null;
}
