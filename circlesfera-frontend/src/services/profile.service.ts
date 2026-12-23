import type { ProfileWithUser, UpdateProfileDto } from '../types';
import { apiClient, changeSession } from './api';

export type ProfileAccountType = 'PERSONAL' | 'CREATOR' | 'BUSINESS';

// One Profile of the signed-in account, as listed by /profiles/my-profiles.
export interface OwnedProfile {
  id: string;
  username: string;
  fullName: string | null;
  avatar: string | null;
  thumbnailUrl?: string | null;
  standardUrl?: string | null;
  accountType: ProfileAccountType;
  verificationLevel?: 'BASIC' | 'VERIFIED' | 'BUSINESS' | 'ELITE';
  isAccountBanned: boolean;
  isSuspended: boolean;
  suspendedUntil: string | null;
  _count?: { posts: number; followers: number; following: number };
}

// Profiles per account, enforced by the backend: 5, or 10 when one of them
// is on the Business plan.
export const MAX_PROFILES_PER_ACCOUNT = 5;
export const MAX_PROFILES_WITH_BUSINESS_PLAN = 10;

export function profileLimit(
  profiles: Pick<OwnedProfile, 'verificationLevel'>[] | undefined,
): number {
  return profiles?.some((profile) => profile.verificationLevel === 'BUSINESS')
    ? MAX_PROFILES_WITH_BUSINESS_PLAN
    : MAX_PROFILES_PER_ACCOUNT;
}

export const profileApi = {
  // The app opens with this one: on a connection that is dead, it is given up
  // and asked again instead of waited for.
  getMyProfile: () =>
    apiClient.get<ProfileWithUser>('profiles/me', { timeout: 20_000 }),

  getProfile: (username: string) =>
    apiClient.get<ProfileWithUser>(`/profiles/${username}`),

  checkUsername: (username: string) =>
    apiClient.get<{ available: boolean; message: string }>(
      `/profiles/check-username/${username}`,
    ),

  updateProfile: (data: UpdateProfileDto) =>
    apiClient.put<ProfileWithUser>('/profiles/me', data),

  getMyProfiles: () => apiClient.get<OwnedProfile[]>('/profiles/my-profiles'),

  createProfile: (data: {
    username: string;
    fullName?: string;
    bio?: string;
    avatar?: string;
    website?: string | null;
    location?: string | null;
    accountType?: ProfileAccountType;
  }) => apiClient.post<OwnedProfile>('/profiles', data),

  switchProfile: (profileId: string) =>
    changeSession('/auth/refresh', (config) =>
      apiClient.post<{ message: string; profile: any }>(
        `/profiles/switch/${profileId}`,
        undefined,
        config,
      ),
    ),

  deactivateAccount: () => apiClient.post('/profiles/me/deactivate'),

  deleteAccount: () => apiClient.delete('/profiles/me'),
};
