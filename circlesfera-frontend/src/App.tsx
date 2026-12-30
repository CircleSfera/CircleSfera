import { lazy, Suspense, useEffect } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';
import { adminTabPath, getAdminHomeTab } from './components/admin/adminNav';
import AdminGuard from './components/auth/AdminGuard';
import AuthGuard from './components/auth/AuthGuard';
import CreatorStudioGuard from './components/auth/CreatorStudioGuard';
import GuestGuard from './components/auth/GuestGuard';
import GuestOnly from './components/auth/GuestOnly';
import WaitlistRedirect from './components/auth/WaitlistRedirect';
import ScrollToTop from './components/common/ScrollToTop';
import {
  LegacyConversationRedirect,
  LegacyPostRedirect,
  LegacyTagRedirect,
} from './components/LegacyRedirects';
import { useAccountLocaleSync } from './hooks/useAccountLocaleSync';
import { useNativeApp } from './hooks/useNativeApp';
import { usePushNotifications } from './hooks/usePushNotifications';
import { useSessionKeepAlive } from './hooks/useSessionKeepAlive';
import AppShell from './layouts/AppShell';
// Page routes
import FeatureDetailPage, {
  ExploreFeatureRedirect,
} from './pages/FeatureDetailPage';
import Home from './pages/Home';
import LandingPage from './pages/LandingPage';
import Login from './pages/Login';
import Register from './pages/Register';
import { Support } from './pages/Support';
import { SupportRequest } from './pages/SupportRequest';
import { useAdminAuthStore } from './stores/adminAuthStore';
import { useAuthStore } from './stores/authStore';
import { useExperimentStore } from './stores/useExperimentStore';
import {
  adminPanelOrigin,
  isAdminPanelHost,
  isBackofficeHost,
} from './utils/adminPanel';
import { useTabLeftBehind } from './utils/sharedSession';

// Loaded on demand, so the first visit downloads only the entry pages.
const Admin = lazy(() => import('./pages/Admin'));
const AdminPanelLogin = lazy(() => import('./pages/AdminPanelLogin'));
const BackofficeApp = lazy(() => import('./pages/backoffice/BackofficeApp'));
const ChatWindow = lazy(() => import('./components/chat/ChatWindow'));
const CommunityGuidelines = lazy(() => import('./pages/CommunityGuidelines'));
const AdvertisingTerms = lazy(() => import('./pages/AdvertisingTerms'));
const ReportIllegalContent = lazy(() => import('./pages/ReportIllegalContent'));
const ContentComposerPage = lazy(
  () => import('./components/ContentComposerPage'),
);
const Creator = lazy(() => import('./pages/Creator'));
const EditsStudio = lazy(() => import('./pages/EditsStudio'));
const EditsHome = lazy(() => import('./pages/EditsHome'));
const Explore = lazy(() => import('./pages/Explore'));
const ExploreMapPage = lazy(() => import('./pages/explore-map/ExploreMapPage'));
const SuggestedPeople = lazy(() => import('./pages/SuggestedPeople'));
const HelpArticle = lazy(() => import('./pages/HelpArticle'));
const HelpCentre = lazy(() => import('./pages/HelpCentre'));
const FeaturesPage = lazy(() => import('./pages/FeaturesPage'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const Frames = lazy(() => import('./pages/Frames'));
const HighlightViewerPage = lazy(() => import('./pages/HighlightViewerPage'));
const LiveBroadcaster = lazy(() => import('./pages/Live/LiveBroadcaster'));
const LiveViewer = lazy(() => import('./pages/Live/LiveViewer'));
const Messages = lazy(() => import('./pages/Messages'));
const LegalNotice = lazy(() => import('./pages/LegalNotice'));
const NotFound = lazy(() => import('./pages/NotFound'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const PostDetail = lazy(() => import('./pages/PostDetail'));
const Pricing = lazy(() => import('./pages/payments/Pricing'));
const PrinciplesPage = lazy(() => import('./pages/PrinciplesPage'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'));
const Profile = lazy(() => import('./pages/Profile'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const TwoStepReset = lazy(() => import('./pages/TwoStepReset'));
const Saved = lazy(() => import('./pages/Saved'));
const SelectChat = lazy(() => import('./components/chat/SelectChat'));
const Settings = lazy(() => import('./pages/Settings'));
const TagFeed = lazy(() => import('./pages/TagFeed'));
const AudioPage = lazy(() => import('./pages/AudioPage'));
const PlacePage = lazy(() => import('./pages/PlacePage'));
const TermsOfService = lazy(() => import('./pages/TermsOfService'));
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'));
const WaitlistLeave = lazy(() => import('./pages/WaitlistLeave'));
const NewsletterUnsubscribe = lazy(
  () => import('./pages/NewsletterUnsubscribe'),
);
// Helper to redirect /profile to current user's profile

// Component to redirect /profile to current user's profile
function ProfileRedirect() {
  const profile = useAuthStore((state) => state.profile);
  const location = useLocation();

  if (!profile?.username) {
    return <Navigate to="/" replace />;
  }

  return (
    <Navigate
      to={`/${profile.username}${location.search}${location.hash}`}
      replace
    />
  );
}

// Helper to redirect /profile/:username to /:username
function RedirectToProfile() {
  const { username } = useParams<{ username: string }>();
  return <Navigate to={`/${username}`} replace />;
}

// Keep Stripe return query params when bouncing /creator → /creator/overview.
function CreatorRootRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={`/creator/overview${location.search}${location.hash}`}
      replace
    />
  );
}

// Legacy register URL — canonical path is /accounts/signup.
function SignupLegacyRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={`/accounts/signup${location.search}${location.hash}`}
      replace
    />
  );
}

// Apex /admin → Admin Panel host (root tabs: /trust, not /admin/trust).
function AdminApexRedirect() {
  const { tab } = useParams<{ tab?: string }>();
  const target = `${adminPanelOrigin()}/${tab || 'trust'}`;
  useEffect(() => {
    window.location.replace(target);
  }, [target]);
  return (
    <div className="h-screen w-full flex items-center justify-center text-white/60 text-sm">
      Redirecting to Admin Panel…
    </div>
  );
}

// Bookmarks: admin host /admin/:tab → /:tab
function LegacyAdminHostRedirect() {
  const { tab } = useParams<{ tab?: string }>();
  return <Navigate to={`/${tab || 'trust'}`} replace />;
}

// Index `/` → permission-aware home (Trust when allowed).
function AdminHomeRedirect() {
  const hasPermission = useAdminAuthStore((s) => s.hasPermission);
  return <Navigate to={adminTabPath(getAdminHomeTab(hasPermission))} replace />;
}

function AdminPanelApp() {
  return (
    <div className="relative min-h-dvh text-white selection:bg-brand-primary/30 overflow-x-clip">
      <ScrollToTop />
      <Suspense
        fallback={
          <div className="h-screen w-full flex items-center justify-center">
            <div className="w-8 h-8 border-4 border-brand-primary border-t-transparent rounded-full animate-spin" />
          </div>
        }
      >
        <Routes>
          <Route path="/login" element={<AdminPanelLogin />} />
          <Route
            path="/"
            element={
              <AdminGuard>
                <AdminHomeRedirect />
              </AdminGuard>
            }
          />
          <Route
            path="/admin"
            element={
              <AdminGuard>
                <AdminHomeRedirect />
              </AdminGuard>
            }
          />
          <Route path="/admin/:tab" element={<LegacyAdminHostRedirect />} />
          <Route
            path="/:tab"
            element={
              <AdminGuard>
                <Admin />
              </AdminGuard>
            }
          />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </div>
  );
}

function App() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isSessionChecked = useAuthStore((state) => state.isSessionChecked);
  const checkSession = useAuthStore((state) => state.checkSession);
  const fetchFlags = useExperimentStore((state) => state.fetchFlags);
  const backoffice = isBackofficeHost();
  // Staff sites have their own session; the participant one is not checked.
  const adminPanel = backoffice || isAdminPanelHost();

  usePushNotifications();
  useNativeApp();
  useAccountLocaleSync();
  // Every file of the app needs a session: it is kept valid while in use.
  // Not by a tab left behind by another one, which starts again if it is not.
  const isLeft = useTabLeftBehind((state) => state.now !== null);
  useSessionKeepAlive(
    !adminPanel && isAuthenticated && isSessionChecked && !isLeft,
  );

  useEffect(() => {
    if (!adminPanel) {
      checkSession();
    }
  }, [checkSession, adminPanel]);

  useEffect(() => {
    if (!adminPanel && isAuthenticated !== undefined) {
      fetchFlags();
    }
  }, [fetchFlags, isAuthenticated, adminPanel]);

  if (backoffice) {
    return (
      <Suspense fallback={null}>
        <BackofficeApp />
      </Suspense>
    );
  }

  if (adminPanel) {
    return <AdminPanelApp />;
  }

  // Hold route rendering until we know whether a persisted "logged in" state
  // Is still valid, to avoid a flash of protected/guest content followed by
  // An immediate redirect.
  if (isAuthenticated && !isSessionChecked) {
    return (
      <div className="h-screen w-full flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-brand-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <Routes>
      <Route element={<AppShell />}>
        {/* Auth routes */}
        <Route
          path="/accounts/login"
          element={
            <GuestGuard>
              <Login />
            </GuestGuard>
          }
        />
        <Route
          path="/accounts/signup"
          element={
            <GuestGuard>
              <Register />
            </GuestGuard>
          }
        />
        {/* The Waitlist is on the front page. */}
        <Route path="/waitlist" element={<WaitlistRedirect />} />
        <Route path="/waitlist/leave" element={<WaitlistLeave />} />
        <Route
          path="/accounts/emailsignup"
          element={<SignupLegacyRedirect />}
        />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route
          path="/newsletter/unsubscribe"
          element={<NewsletterUnsubscribe />}
        />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/accounts/two-step-reset" element={<TwoStepReset />} />

        {/* ... (static redirects remain same) */}

        {/* Home feed or Landing Page based on auth */}
        <Route
          path="/"
          element={
            isAuthenticated ? (
              <AuthGuard>
                <Home />
              </AuthGuard>
            ) : (
              <LandingPage />
            )
          }
        />

        {/* Onboarding Wizard */}
        <Route
          path="/onboarding"
          element={
            <AuthGuard>
              <Onboarding />
            </AuthGuard>
          }
        />

        {/* Explore */}
        <Route
          path="/explore"
          element={
            <AuthGuard>
              <Explore />
            </AuthGuard>
          }
        />

        {/* Create post - opens modal */}
        <Route
          path="/create"
          element={
            <AuthGuard>
              <ContentComposerPage />
            </AuthGuard>
          }
        />

        {/* Edits Studio */}
        <Route
          path="/edits"
          element={
            <AuthGuard>
              <EditsHome />
            </AuthGuard>
          }
        />
        <Route
          path="/edits/editor"
          element={
            <AuthGuard>
              <EditsStudio />
            </AuthGuard>
          }
        />

        {/* Live Spaces */}
        <Route
          path="/live/broadcast"
          element={
            <AuthGuard>
              <LiveBroadcaster />
            </AuthGuard>
          }
        />
        <Route
          path="/live/:streamId"
          element={
            <AuthGuard>
              <LiveViewer />
            </AuthGuard>
          }
        />

        {/* Every suggested person — before /explore/:feature */}
        <Route
          path="/explore/people"
          element={
            <AuthGuard>
              <SuggestedPeople />
            </AuthGuard>
          }
        />

        {/* Explore map — before /explore/:feature and tags sibling */}
        <Route
          path="/explore/map"
          element={
            <AuthGuard>
              <ExploreMapPage />
            </AuthGuard>
          }
        />

        {/* Tags — before /explore/:feature so "tags" is not treated as a feature slug */}
        <Route
          path="/explore/tags/:tag"
          element={
            <AuthGuard>
              <TagFeed />
            </AuthGuard>
          }
        />
        <Route
          path="/explore/places/:id"
          element={
            <AuthGuard>
              <PlacePage />
            </AuthGuard>
          }
        />
        <Route
          path="/audio/:id"
          element={
            <AuthGuard>
              <AudioPage />
            </AuthGuard>
          }
        />
        {/* Keep old route for compatibility */}
        <Route path="/tags/:tag" element={<LegacyTagRedirect />} />

        {/* Legacy guest deep-dives → /features/:slug */}
        <Route path="/explore/:feature" element={<ExploreFeatureRedirect />} />

        {/* Post detail - /p/:id */}
        <Route
          path="/p/:id"
          element={
            <AuthGuard>
              <PostDetail />
            </AuthGuard>
          }
        />
        {/* Keep old route for compatibility */}
        <Route path="/post/:id" element={<LegacyPostRedirect />} />

        {/* Direct messages — Messages shell stays eager; chat panes are lazy */}
        <Route
          path="/direct/inbox"
          element={
            <AuthGuard>
              <Messages />
            </AuthGuard>
          }
        >
          <Route index element={<SelectChat />} />
          <Route path="t/:id" element={<ChatWindow />} />
        </Route>
        {/* Keep old routes for compatibility */}
        <Route
          path="/messages"
          element={<Navigate to="/direct/inbox" replace />}
        />
        <Route path="/messages/:id" element={<LegacyConversationRedirect />} />

        {/* Account hub — reserved auth paths declared above */}
        <Route
          path="/accounts"
          element={
            <AuthGuard>
              <Settings />
            </AuthGuard>
          }
        />
        <Route
          path="/accounts/:section"
          element={
            <AuthGuard>
              <Settings />
            </AuthGuard>
          }
        />
        <Route path="/settings" element={<Navigate to="/accounts" replace />} />

        {/* Pricing & Subscriptions - Public for Stripe Compliance */}
        <Route path="/pricing" element={<Pricing />} />

        {/* Profile redirect - redirects /profile to /:username */}
        <Route
          path="/profile"
          element={
            <AuthGuard>
              <ProfileRedirect />
            </AuthGuard>
          }
        />
        <Route
          path="/profile/:username"
          element={
            <AuthGuard>
              {/* Use a function component to access params and redirect dynamically */}
              <RedirectToProfile />
            </AuthGuard>
          }
        />

        {/* Admin Panel lives on admin.circlesfera.com — redirect apex /admin */}
        <Route path="/admin" element={<AdminApexRedirect />} />
        <Route path="/admin/:tab" element={<AdminApexRedirect />} />

        {/* Notifications */}
        <Route
          path="/notifications"
          element={
            <AuthGuard>
              <Notifications />
            </AuthGuard>
          }
        />

        {/* Frames (Reels) */}
        <Route
          path="/frames"
          element={
            <AuthGuard>
              <Frames />
            </AuthGuard>
          }
        />

        {/* Saved posts */}
        <Route
          path="/saved"
          element={
            <AuthGuard>
              <Saved />
            </AuthGuard>
          }
        />

        {/* Creator Studio — preserve query (e.g. Stripe return ?promotion=) */}
        <Route path="/creator" element={<CreatorRootRedirect />} />
        <Route
          path="/creator/:tab"
          element={
            <CreatorStudioGuard>
              <Creator />
            </CreatorStudioGuard>
          }
        />

        <Route
          path="/stories/highlights/:id"
          element={
            <AuthGuard>
              <HighlightViewerPage />
            </AuthGuard>
          }
        />

        {/* Static Pages — before /:username so they are not captured as usernames */}
        <Route path="/terms" element={<TermsOfService />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/guidelines" element={<CommunityGuidelines />} />
        <Route path="/advertising-terms" element={<AdvertisingTerms />} />
        <Route path="/legal-notice" element={<LegalNotice />} />
        <Route
          path="/report-illegal-content"
          element={<ReportIllegalContent />}
        />
        <Route path="/support" element={<Support />} />
        <Route
          path="/support/requests/:id"
          element={
            <AuthGuard>
              <SupportRequest />
            </AuthGuard>
          }
        />
        <Route
          path="/features"
          element={
            <GuestOnly>
              <FeaturesPage />
            </GuestOnly>
          }
        />
        <Route path="/features/:slug" element={<FeatureDetailPage />} />
        <Route
          path="/principles"
          element={
            <GuestOnly>
              <PrinciplesPage />
            </GuestOnly>
          }
        />
        <Route path="/help" element={<HelpCentre />} />
        <Route path="/help/:slug" element={<HelpArticle />} />
        {/* The questions that lived here are articles of the help centre */}
        <Route path="/faq" element={<Navigate to="/help" replace />} />

        {/* User profile (after static routes to avoid conflicts) */}
        <Route
          path="/:username"
          element={
            <AuthGuard>
              <Profile />
            </AuthGuard>
          }
        />

        {/* Catch-all 404 — must be last (after /:username) */}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export default App;
