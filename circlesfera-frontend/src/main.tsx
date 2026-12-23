import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, startTransition } from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { BrowserRouter } from 'react-router-dom';
import { AppUpdateOnNavigation } from './components/AppUpdateOnNavigation';
import { AppToaster } from './components/ui/AppToaster';
import { buttonLook } from './components/ui/buttonLook';
import { HistoryPlace, passOldGuards } from './hooks/useBackGuard';
import { i18nReady } from './i18n';
import { initSentry } from './sentry.ts';
import { watchStoredMedia } from './services/mediaGrantRewriter';
import { watchForAppUpdates } from './utils/appUpdates';
import { moveToOneAddress } from './utils/oneAddress';
import { watchForStaleBuild } from './utils/staleBuild';
import './index.css';
import App from './App.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';

initSentry();
watchForStaleBuild();
watchStoredMedia();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// The first screen waits for the catalog of the person's language.
const root = createRoot(document.getElementById('root')!);
const renderApp = () =>
  // As a transition, React builds the first screen in short slices instead of
  // one long task, so the page keeps answering while it starts.
  startTransition(() =>
    root.render(
      <StrictMode>
        <ErrorBoundary>
          <HelmetProvider>
            <QueryClientProvider client={queryClient}>
              <BrowserRouter useTransitions={false}>
                <HistoryPlace />
                <App />
                <AppUpdateOnNavigation />
                <AppToaster />
              </BrowserRouter>
            </QueryClientProvider>
          </HelmetProvider>
        </ErrorBoundary>
      </StrictMode>,
    ),
  );

// No catalog could be downloaded, so there is no text to show the app with.
// This screen cannot be translated either: it says the same in both languages.
const renderStartupError = () =>
  root.render(
    <main className="min-h-dvh flex flex-col items-center justify-center gap-6 px-4 text-center bg-surface-base text-white">
      <div className="space-y-2 max-w-sm">
        <p className="text-base font-semibold">
          CircleSfera could not load. Check your connection and try again.
        </p>
        <p className="text-base text-white/80" lang="es">
          CircleSfera no se pudo cargar. Comprueba tu conexión e inténtalo de
          nuevo.
        </p>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className={buttonLook('primary')}
      >
        Try again · Reintentar
      </button>
    </main>,
  );

// A page opened on www leaves for circlesfera.com before the app starts.
if (!moveToOneAddress()) {
  passOldGuards();
  i18nReady.then(renderApp, renderStartupError);
}

// Register Service Worker for PWA & Push Notifications auto-initiation
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    watchForAppUpdates(navigator.serviceWorker);
  });
}
