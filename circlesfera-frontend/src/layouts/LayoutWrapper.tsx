import { useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import EmailVerificationBanner from '../components/auth/EmailVerificationBanner';
import { GlobalKeyboardShortcuts } from '../components/common/GlobalKeyboardShortcuts';
import { OfflineIndicator } from '../components/common/OfflineIndicator';
import BottomNav from '../components/navigation/BottomNav';
import Sidebar from '../components/navigation/Sidebar';
import TopNav from '../components/navigation/TopNav';
import StoryViewer from '../components/StoryViewer';
import { realtimeService } from '../services/realtime.service';
import { useAuthStore } from '../stores/authStore';
import { useNotificationsStore } from '../stores/notificationsStore';
import { useStoryStore } from '../stores/storyStore';
import { noticeLine } from '../utils/noticeSender';
import {
  getContentShell,
  hidesBottomNav,
  hidesTopNav,
  isEditsPath,
  isLegalPath,
  isViewportLockedShell,
} from './contentShell';

export default function LayoutWrapper({
  children,
  showNavigation = true,
}: {
  children: React.ReactNode;
  showNavigation?: boolean;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hideNavRoutes = [
    '/accounts/login',
    '/accounts/signup',
    '/accounts/emailsignup',
    '/onboarding',
    '/verify-email',
  ];

  const shell = getContentShell(location.pathname);
  const isAdminRoute = location.pathname.startsWith('/admin');
  const isFramesRoute = shell === 'vertical';
  const isEditsRoute = isEditsPath(location.pathname);
  const isLegalScreen = isAuthenticated && isLegalPath(location.pathname);
  const hideTopNavRoute = hidesTopNav(shell) || isLegalScreen;
  const hideBottomNavRoute = hidesBottomNav(shell) || isLegalScreen;
  const isViewportLocked = isViewportLockedShell(shell);
  // The edits studio keeps the narrow rail of icons at every width
  const isCreateComposer =
    shell === 'create' && location.pathname.startsWith('/create');

  const marketingRoutes = [
    '/features',
    '/principles',
    '/help',
    '/terms',
    '/privacy',
    '/support',
    '/pricing',
    '/explore',
    '/guidelines',
    '/advertising-terms',
    '/report-illegal-content',
    '/legal-notice',
  ];
  // Inside a conversation the phone shows the conversation alone: no top
  // bar and no bottom bar, so the message field sits at the bottom.
  const isConversationRoute = location.pathname.includes('/direct/inbox/t/');

  // The root address is the landing for a visitor and the home feed once
  // signed in; only the landing is a public page.
  const isGuestLanding = location.pathname === '/' && !isAuthenticated;

  const isMarketingRoute =
    isGuestLanding ||
    marketingRoutes.some(
      (r) => location.pathname === r || location.pathname.startsWith(`${r}/`),
    );

  const shouldShowNav =
    showNavigation &&
    isAuthenticated &&
    !hideNavRoutes.includes(location.pathname) &&
    !isAdminRoute;

  useEffect(() => {
    if (isAuthenticated) {
      realtimeService.connect();
    } else {
      realtimeService.disconnect();
    }
    return () => realtimeService.disconnect();
  }, [isAuthenticated]);

  const liveNotifications = useNotificationsStore(
    (state) => state.liveNotifications,
  );
  const latestNotification = liveNotifications[0];

  const { isOpen, stories, initialIndex, between, closeStories } =
    useStoryStore();

  // A link on a story (a hashtag, a mention, a place) leads to another page:
  // the story closes so that page shows.
  const pageKey = `${location.pathname}${location.search}`;
  const lastPageKey = useRef(pageKey);
  useEffect(() => {
    if (lastPageKey.current === pageKey) return;
    lastPageKey.current = pageKey;
    if (isOpen) closeStories();
  }, [pageKey, isOpen, closeStories]);

  const showAppSidebar = shouldShowNav;

  useLayoutEffect(() => {
    if (!isViewportLocked) {
      return;
    }

    const html = document.documentElement;
    const body = document.body;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';

    return () => {
      html.style.removeProperty('overflow');
      body.style.removeProperty('overflow');
      body.style.removeProperty('overscroll-behavior');
    };
  }, [isViewportLocked]);

  // The room the side menu takes: a rail, or the whole menu when it fits.
  const besideMenu = !showAppSidebar
    ? ''
    : isEditsRoute
      ? 'md:pl-17'
      : 'md:pl-17 xl:pl-65';

  return (
    <div
      className={`relative text-white selection:bg-purple-500/30 ${
        isViewportLocked
          ? 'h-dvh overflow-hidden flex flex-col'
          : 'min-h-dvh flex flex-col overflow-x-clip'
      }`}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-100 focus:px-6 focus:py-3 focus:bg-primary focus:text-white focus:rounded-xl focus:shadow-2xl focus:outline-none transition-all"
      >
        {t('nav.skip_to_content')}
      </a>
      <OfflineIndicator />
      <GlobalKeyboardShortcuts />

      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {latestNotification &&
          t('notifications.announced', {
            notice: noticeLine(latestNotification, t),
          })}
      </div>

      {shouldShowNav && !isConversationRoute && !hideTopNavRoute && <TopNav />}

      {shouldShowNav && (
        <EmailVerificationBanner
          immersive={hideTopNavRoute}
          besideMenu={besideMenu}
        />
      )}

      {shouldShowNav && (
        <>
          {showAppSidebar && <Sidebar compact={isEditsRoute} />}
          {!hideBottomNavRoute && !isConversationRoute && <BottomNav />}
        </>
      )}

      <main
        id="main-content"
        className={`flex-1 min-h-0 w-full flex flex-col ${besideMenu} ${
          shouldShowNav &&
          !isConversationRoute &&
          (isFramesRoute || location.pathname.startsWith('/direct'))
            ? 'max-md:pb-[calc(var(--nav-bottom-height)+env(safe-area-inset-bottom,0px))]'
            : ''
        }`}
        data-content-shell={shell}
        data-create-composer={isCreateComposer ? 'true' : undefined}
      >
        {shouldShowNav && !isConversationRoute && !hideTopNavRoute && (
          <div
            className="md:hidden shrink-0"
            style={{
              height:
                'calc(var(--nav-top-height) + env(safe-area-inset-top, 0px))',
            }}
          />
        )}

        <div
          className={`w-full flex flex-col flex-1 min-h-0 ${
            location.pathname.startsWith('/direct')
              ? 'h-full min-h-0'
              : isViewportLocked
                ? 'h-full min-h-0'
                : `min-h-0 flex-1 ${isMarketingRoute ? '' : 'md:pb-8'}`
          } overflow-x-clip`}
          style={
            shouldShowNav &&
            !hideBottomNavRoute &&
            !isMarketingRoute &&
            // Frames and messages already leave room for the bottom bar on
            // <main>; adding it here too pushed the frame up.
            !isFramesRoute &&
            !location.pathname.startsWith('/direct')
              ? {
                  paddingBottom:
                    'calc(var(--nav-bottom-height) + env(safe-area-inset-bottom, 0px))',
                }
              : undefined
          }
        >
          <div
            className={
              shouldShowNav &&
              !location.pathname.startsWith('/direct') &&
              !location.pathname.startsWith('/admin') &&
              !isViewportLocked &&
              !isMarketingRoute
                ? 'mx-auto max-w-5xl 2xl:max-w-7xl px-4 md:px-5 lg:px-6 w-full flex-1 flex flex-col'
                : `w-full h-full min-h-0 flex-1 flex flex-col ${
                    location.pathname.startsWith('/direct')
                      ? 'md:items-center md:justify-center'
                      : ''
                  } ${shouldShowNav && !isViewportLocked && !isMarketingRoute ? 'md:pb-10' : ''}`
            }
          >
            {children}
          </div>
        </div>
      </main>

      {isOpen && stories.length > 0 && (
        <StoryViewer
          stories={stories}
          initialIndex={initialIndex}
          adsBetween={between}
          onClose={closeStories}
        />
      )}
    </div>
  );
}
