import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Each critical service method must call the right HTTP method, path and
// body: a typo here breaks sign-in, payments or moderation silently.
const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('./api', () => ({
  apiClient: client,
  changeSession: (_path: string, send: (config: object) => unknown) =>
    send({ _retry: true }),
}));

import * as appeals from './appeals.service';
import { authApi } from './auth.service';
import { bookmarksApi } from './bookmarks.service';
import { paymentsApi } from './payments.service';
import { profileApi } from './profile.service';
import { reportsApi } from './reports.service';
import { signInsApi } from './signIns.service';
import { usersApi } from './users.service';
import { waitlistApi } from './waitlist.service';

type Verb = keyof typeof client;
type Case = [name: string, call: () => unknown, verb: Verb, args: unknown[]];

const cases: Case[] = [
  // Sign-in and account security
  [
    'auth.register',
    () => authApi.register({ email: 'a' } as never),
    'post',
    // With the legal texts the app shows, the ones the person accepts.
    ['/auth/register', { email: 'a', legalNotice: LEGAL_NOTICE_SEEN }],
  ],
  [
    'auth.login',
    () => authApi.login({ identifier: 'a', password: 'p' }),
    'post',
    ['/auth/login', { identifier: 'a', password: 'p' }],
  ],
  [
    'auth.logout with token',
    () => authApi.logout('rt'),
    'post',
    ['/auth/logout', { refreshToken: 'rt' }],
  ],
  ['auth.logout', () => authApi.logout(), 'post', ['/auth/logout', {}]],
  [
    'auth.registration',
    () => authApi.registration(),
    'get',
    ['/auth/registration', { timeout: 4000 }],
  ],
  [
    'waitlist.join',
    () => waitlistApi.join({ email: 'a@b.c', locale: 'es' }),
    'post',
    ['/waitlist', { email: 'a@b.c', locale: 'es' }],
  ],
  [
    'auth.verifyEmail',
    () => authApi.verifyEmail('tok'),
    'post',
    ['/auth/verify-email', { token: 'tok' }],
  ],
  [
    'waitlist.invitation',
    () => waitlistApi.invitation('tok'),
    'post',
    ['/waitlist/invitation', { token: 'tok' }, { timeout: 4000 }],
  ],
  [
    'waitlist.leave',
    () => waitlistApi.leave('tok'),
    'post',
    ['/waitlist/leave', { token: 'tok' }],
  ],
  [
    'auth.unsubscribeNewsletter',
    () => authApi.unsubscribeNewsletter('tok'),
    'post',
    ['/newsletter/unsubscribe', { token: 'tok' }],
  ],
  [
    'auth.resendVerification',
    () => authApi.resendVerification(),
    'post',
    ['/auth/resend-verification'],
  ],
  [
    'auth.requestReset',
    () => authApi.requestReset('a@b.c'),
    'post',
    ['/auth/request-reset', { email: 'a@b.c' }],
  ],
  [
    'auth.resetPassword',
    () => authApi.resetPassword({ token: 't', newPassword: 'n' }),
    'post',
    ['/auth/reset-password', { token: 't', newPassword: 'n' }],
  ],
  [
    'auth.changePassword',
    () =>
      authApi.changePassword({
        currentPassword: 'old password',
        newPassword: 'new password',
      }),
    'post',
    [
      '/auth/change-password',
      { currentPassword: 'old password', newPassword: 'new password' },
    ],
  ],
  [
    'auth.generate2fa',
    () => authApi.generate2fa({ currentPassword: 'p' }),
    'post',
    ['/2fa/generate', { currentPassword: 'p' }],
  ],
  [
    'auth.enable2fa',
    () => authApi.enable2fa({ code: '123456' }),
    'post',
    ['/2fa/turn-on', { twoFactorAuthenticationCode: '123456' }],
  ],
  [
    'auth.disable2fa',
    () => authApi.disable2fa({ code: '123456' }),
    'post',
    ['/2fa/turn-off', { twoFactorAuthenticationCode: '123456' }],
  ],
  [
    'auth.disable2fa with a recovery code',
    () => authApi.disable2fa({ recoveryCode: 'abcde-23456' }),
    'post',
    ['/2fa/turn-off', { recoveryCode: 'abcde-23456' }],
  ],
  ['auth.get2faStatus', () => authApi.get2faStatus(), 'get', ['/2fa']],
  [
    'auth.stopTwoStepReset',
    () => authApi.stopTwoStepReset(),
    'post',
    ['/2fa/reset/stop'],
  ],
  [
    'auth.openTwoStepResetLink',
    () => authApi.openTwoStepResetLink('t'),
    'post',
    ['/2fa/reset/link', { token: 't' }],
  ],
  [
    'auth.confirmTwoStepReset',
    () => authApi.confirmTwoStepReset('t', 'p'),
    'post',
    ['/2fa/reset/confirm', { token: 't', password: 'p' }],
  ],
  [
    'auth.stopTwoStepResetByLink',
    () => authApi.stopTwoStepResetByLink('t'),
    'post',
    ['/2fa/reset/stop-by-link', { token: 't' }],
  ],
  [
    'auth.makeRecoveryCodes',
    () => authApi.makeRecoveryCodes({ code: '123456' }),
    'post',
    ['/2fa/recovery-codes', { twoFactorAuthenticationCode: '123456' }],
  ],
  // Saving a post
  [
    'bookmarks.toggle',
    () => bookmarksApi.toggle('p1'),
    'post',
    ['bookmarks/p1', { collectionId: undefined }],
  ],
  [
    'bookmarks.toggle into a collection',
    () => bookmarksApi.toggle('p1', 'c1'),
    'post',
    ['bookmarks/p1', { collectionId: 'c1' }],
  ],
  [
    'bookmarks.updateCollection',
    () => bookmarksApi.updateCollection('p1', 'c1'),
    'patch',
    ['bookmarks/p1/collection', { collectionId: 'c1' }],
  ],
  [
    'bookmarks.check',
    () => bookmarksApi.check('p1'),
    'get',
    ['bookmarks/p1/check'],
  ],
  [
    'bookmarks.getAll',
    () => bookmarksApi.getAll(2, 12, 'c1'),
    'get',
    ['bookmarks', { params: { page: 2, limit: 12, collectionId: 'c1' } }],
  ],
  ['auth.getSessions', () => authApi.getSessions(), 'get', ['/auth/sessions']],
  // How each Profile signs in
  ['signIns.list', () => signInsApi.list(), 'get', ['/sign-ins']],
  [
    'signIns.giveOwn',
    () =>
      signInsApi.giveOwn({
        profileId: 'p1',
        email: 'own@example.com',
        password: 'new',
        currentPassword: 'current',
      }),
    'post',
    [
      '/sign-ins',
      {
        profileId: 'p1',
        email: 'own@example.com',
        password: 'new',
        currentPassword: 'current',
      },
    ],
  ],
  [
    'signIns.share',
    () =>
      signInsApi.share({
        profileId: 'p1',
        signInId: 's1',
        currentPassword: 'current',
      }),
    'post',
    [
      '/sign-ins/share',
      { profileId: 'p1', signInId: 's1', currentPassword: 'current' },
    ],
  ],

  [
    'auth.revokeSession',
    () => authApi.revokeSession('s1'),
    'delete',
    ['/auth/sessions/s1'],
  ],
  [
    'auth.revokeOtherSessions',
    () => authApi.revokeOtherSessions(),
    'delete',
    ['/auth/sessions/other'],
  ],
  // Payments
  [
    'payments.getPlans',
    () => paymentsApi.getPlans(),
    'get',
    ['/payments/plans'],
  ],
  [
    'payments.checkout monthly',
    () =>
      paymentsApi.createSubscriptionCheckout('p1', 'MONTHLY', {
        withdrawalConsent: true,
      }),
    'post',
    [
      '/payments/checkout',
      { planId: 'p1', billingCycle: 'MONTHLY', withdrawalConsent: true },
    ],
  ],
  [
    'payments.checkout yearly',
    () =>
      paymentsApi.createSubscriptionCheckout('p1', 'YEARLY', {
        withdrawalConsent: true,
      }),
    'post',
    [
      '/payments/checkout',
      { planId: 'p1', billingCycle: 'YEARLY', withdrawalConsent: true },
    ],
  ],
  [
    'payments.portal',
    () => paymentsApi.getBillingPortalUrl(),
    'get',
    ['/payments/portal'],
  ],
  [
    'payments.status',
    () => paymentsApi.getBillingStatus(),
    'get',
    ['/payments/status'],
  ],
  [
    'payments.cancelPlan',
    () => paymentsApi.cancelPlan(),
    'post',
    ['/payments/plan/cancel'],
  ],
  [
    'payments.resumePlan',
    () => paymentsApi.resumePlan(),
    'post',
    ['/payments/plan/resume'],
  ],
  [
    'payments.cancelStudioPro',
    () => paymentsApi.cancelStudioPro(),
    'post',
    ['/payments/plan/studio-pro/cancel'],
  ],
  [
    'payments.resumeStudioPro',
    () => paymentsApi.resumeStudioPro(),
    'post',
    ['/payments/plan/studio-pro/resume'],
  ],
  [
    'payments.switchPlanToYearly',
    () => paymentsApi.switchPlanToYearly({ withdrawalConsent: true }),
    'post',
    ['/payments/plan/yearly', { withdrawalConsent: true }],
  ],
  [
    'payments.previewPlanChange',
    () => paymentsApi.previewPlanChange('p1'),
    'get',
    ['/payments/plan/change', { params: { planId: 'p1' } }],
  ],
  [
    'payments.changePlan',
    () => paymentsApi.changePlan({ planId: 'p1', direction: 'down' }),
    'post',
    ['/payments/plan/change', { planId: 'p1', direction: 'down' }],
  ],
  [
    'payments.keepPlan',
    () => paymentsApi.keepPlan(),
    'post',
    ['/payments/plan/change/undo'],
  ],
  [
    'payments.withdrawPlan',
    () => paymentsApi.withdrawPlan(),
    'post',
    ['/payments/plan/withdraw'],
  ],
  [
    'payments.withdrawStudioPro',
    () => paymentsApi.withdrawStudioPro(),
    'post',
    ['/payments/plan/studio-pro/withdraw'],
  ],
  [
    'payments.ledger',
    () => paymentsApi.getLedger(),
    'get',
    ['/payments/ledger', { responseType: 'blob' }],
  ],
  [
    'payments.adminLedger',
    () => paymentsApi.getAdminLedger(),
    'get',
    ['/payments/admin/ledger', { responseType: 'blob' }],
  ],
  // Moderation: reports and appeals
  [
    'reports.create',
    () =>
      reportsApi.create({ targetType: 'POST', targetId: 'p', reason: 'SPAM' }),
    'post',
    ['reports', { targetType: 'POST', targetId: 'p', reason: 'SPAM' }],
  ],
  ['reports.getMine', () => reportsApi.getMine(), 'get', ['reports/me']],
  ['reports.getAll', () => reportsApi.getAll(), 'get', ['reports']],
  [
    'reports.update',
    () => reportsApi.update('r1', 'RESOLVED'),
    'patch',
    ['reports/r1', { status: 'RESOLVED' }],
  ],
  [
    'appeals.create',
    () =>
      appeals.createAppeal({
        targetType: 'STRIKE',
        targetId: 's',
        reason: 'x',
      } as never),
    'post',
    ['/appeals', { targetType: 'STRIKE', targetId: 's', reason: 'x' }],
  ],
  [
    'appeals.mine',
    () => appeals.getMyAppeals(),
    'get',
    ['/appeals/my-appeals'],
  ],
  [
    'appeals.admin',
    () => appeals.getAdminAppeals(2, 10, 'PENDING'),
    'get',
    ['/appeals/admin', { params: { page: 2, limit: 10, status: 'PENDING' } }],
  ],
  [
    'appeals.admin defaults',
    () => appeals.getAdminAppeals(),
    'get',
    ['/appeals/admin', { params: { page: 1, limit: 20, status: undefined } }],
  ],
  [
    'appeals.update',
    () => appeals.updateAdminAppeal('a1', { status: 'APPROVED' } as never),
    'patch',
    ['/appeals/admin/a1', { status: 'APPROVED' }],
  ],
  ['strikes.mine', () => appeals.getMyStrikes(), 'get', ['/strikes/me']],
  // Account and profiles
  [
    'users.suggestions',
    () => usersApi.getSuggestions(),
    'get',
    ['/users/suggestions', { params: { limit: 10 } }],
  ],
  [
    'users.requestExport',
    () => usersApi.requestExport(),
    'get',
    ['/users/gdpr/export'],
  ],
  [
    'users.exportHistory',
    () => usersApi.getExportHistory(),
    'get',
    ['/users/gdpr/exports'],
  ],
  [
    'users.identitySession',
    () => usersApi.createIdentitySession('https://x'),
    'post',
    ['/users/identity-session', { returnUrl: 'https://x' }],
  ],
  [
    'users.syncIdentity',
    () => usersApi.syncIdentitySession(),
    'post',
    ['/users/identity-session/sync'],
  ],
  [
    'users.getSettings',
    () => usersApi.getSettings(),
    'get',
    ['/users/me/settings'],
  ],
  [
    'users.updateSettings',
    () => usersApi.updateSettings({ pushNotifications: false }),
    'put',
    ['/users/me/settings', { pushNotifications: false }],
  ],
  [
    'users.scheduleDeletion',
    () => usersApi.scheduleDeletion(),
    'delete',
    ['/users/me'],
  ],
  [
    'users.cancelDeletion',
    () => usersApi.cancelScheduledDeletion(),
    'post',
    ['/users/me/restore'],
  ],
  [
    'profile.me',
    () => profileApi.getMyProfile(),
    'get',
    ['profiles/me', { timeout: 20_000 }],
  ],
  ['profile.get', () => profileApi.getProfile('ana'), 'get', ['/profiles/ana']],
  [
    'profile.checkUsername',
    () => profileApi.checkUsername('ana'),
    'get',
    ['/profiles/check-username/ana'],
  ],
  [
    'profile.update',
    () => profileApi.updateProfile({ bio: 'b' } as never),
    'put',
    ['/profiles/me', { bio: 'b' }],
  ],
  [
    'profile.mine',
    () => profileApi.getMyProfiles(),
    'get',
    ['/profiles/my-profiles'],
  ],
  [
    'profile.create',
    () => profileApi.createProfile({ username: 'ana2' }),
    'post',
    ['/profiles', { username: 'ana2' }],
  ],
  [
    'profile.switch',
    () => profileApi.switchProfile('p2'),
    'post',
    ['/profiles/switch/p2', undefined, { _retry: true }],
  ],
  [
    'profile.deactivate',
    () => profileApi.deactivateAccount(),
    'post',
    ['/profiles/me/deactivate'],
  ],
  [
    'profile.delete',
    () => profileApi.deleteAccount(),
    'delete',
    ['/profiles/me'],
  ],
];

describe('critical services', () => {
  beforeEach(() => {
    for (const fn of Object.values(client)) {
      fn.mockReset().mockResolvedValue({ data: 'payload' });
    }
  });

  it.each(cases)('%s', async (_name, call, verb, args) => {
    await call();
    expect(client[verb]).toHaveBeenCalledWith(...args);
    for (const [other, fn] of Object.entries(client)) {
      if (other !== verb) expect(fn).not.toHaveBeenCalled();
    }
  });

  it('services that unwrap the response return its data', async () => {
    await expect(paymentsApi.getPlans()).resolves.toBe('payload');
    await expect(appeals.getMyAppeals()).resolves.toBe('payload');
    await expect(usersApi.createIdentitySession('x')).resolves.toBe('payload');
  });
});
