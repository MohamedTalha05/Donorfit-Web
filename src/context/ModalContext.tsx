import React, { createContext, useContext, useState, ReactNode } from 'react';
import { I18nProvider, LANG_STORAGE_KEY, localizePath, parsePath, type Lang } from '../i18n/index.tsx';
import { LEGACY_ROUTE_REDIRECTS } from '../data/redirects.ts';
import { APP_SIGNUP_URL, DEMO_BOOKING_URL, openInNewTab } from '../data/links.ts';

/**
 * English has no URL prefix, so "/en" and "/en/…" are mapped to "/" and "/…" (the build also writes a
 * static redirect page for /en). Retired URLs ("/de/solutions/ngos") map to their replacement in the
 * same language. Everything else passes through, so unknown paths still show the 404 page.
 */
function redirectPath(pathname: string): string {
  if (pathname === '/en' || pathname.startsWith('/en/')) pathname = pathname.slice(3) || '/';
  const { lang, path } = parsePath(pathname);
  const target = LEGACY_ROUTE_REDIRECTS[path.replace(/\/$/, '')];
  return target ? localizePath(target, lang) : pathname;
}

interface ModalContextType {
  isBookDemoOpen: boolean;
  isGetStartedOpen: boolean;
  isCookieSettingsOpen: boolean;
  openBookDemo: (presetModule?: string) => void;
  closeBookDemo: () => void;
  openGetStarted: (presetModule?: string) => void;
  closeGetStarted: () => void;
  openCookieSettings: () => void;
  closeCookieSettings: () => void;
  selectedModule: string | null;
  /** Language-neutral route, e.g. "/pricing" (also on /de/pricing). */
  currentRoute: string;
  /** Navigate to a language-neutral route; the active language prefix is added automatically. */
  navigateTo: (route: string) => void;
  /** Active language (from the URL). */
  lang: Lang;
  /** Switch language, stay on the same page, and remember the choice. */
  setLang: (lang: Lang) => void;
  /** Public href for a route in the active (or given) language. */
  localize: (route: string, lang?: Lang) => string;
}

const ModalContext = createContext<ModalContextType | undefined>(undefined);

/** initialPath: the URL path to render on the server (build-time prerendering); the browser uses its own location. */
export function ModalProvider({ children, initialPath }: { children: ReactNode; initialPath?: string }) {
  const [isBookDemoOpen, setIsBookDemoOpen] = useState(false);
  const [isGetStartedOpen, setIsGetStartedOpen] = useState(false);
  const [isCookieSettingsOpen, setIsCookieSettingsOpen] = useState(false);
  const [selectedModule, setSelectedModule] = useState<string | null>(null);

  // The browser pathname is the source of truth: '/de/…' = German, anything else = English.
  const [pathname, setPathname] = useState<string>(() => {
    if (typeof window === 'undefined') return redirectPath(initialPath ?? '/');
    const original = window.location.pathname || '/';
    const path = redirectPath(original);
    if (path !== original) window.history.replaceState({}, '', path + window.location.search + window.location.hash);
    // A returning visitor who chose German keeps it, even when arriving on an English URL.
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(LANG_STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
    if (stored === 'de' && parsePath(path).lang === 'en') {
      const target = localizePath(path, 'de') + window.location.search + window.location.hash;
      window.history.replaceState({}, '', target);
      return localizePath(path, 'de');
    }
    return path;
  });
  const { lang, path: currentRoute } = parsePath(pathname);

  const localize = (route: string, l: Lang = lang) => localizePath(route, l);

  const navigateTo = (route: string) => {
    const target = redirectPath(localizePath(route, lang));
    setPathname(target.split('?')[0].split('#')[0]);
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', target);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const setLang = (next: Lang) => {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      /* storage unavailable */
    }
    if (next === lang) return;
    const target = localizePath(currentRoute, next);
    setPathname(target);
    window.history.pushState({}, '', target + window.location.search + window.location.hash);
  };

  // Sync with browser back/forward buttons
  React.useEffect(() => {
    const handlePopState = () => {
      const original = window.location.pathname || '/';
      const path = redirectPath(original);
      if (path !== original) window.history.replaceState({}, '', path + window.location.search + window.location.hash);
      setPathname(path);
      window.scrollTo({ top: 0, behavior: 'instant' });
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  /**
   * "Book a Demo" opens the Calendly booking page in a new tab (the on-site demo modal is no longer used).
   * presetModule is kept for call-site compatibility.
   */
  const openBookDemo = (_presetModule?: string) => {
    openInNewTab(DEMO_BOOKING_URL);
  };

  const closeBookDemo = () => {
    setIsBookDemoOpen(false);
    setSelectedModule(null);
  };

  /**
   * "Get started" opens the real sign-up in the Donorfit app in a new tab (same as the navbar's Sign up).
   * The former on-site modal only showed a confirmation without sending anything.
   * presetModule is kept for call-site compatibility.
   */
  const openGetStarted = (_presetModule?: string) => {
    openInNewTab(APP_SIGNUP_URL);
  };

  const closeGetStarted = () => {
    setIsGetStartedOpen(false);
    setSelectedModule(null);
  };

  const openCookieSettings = () => {
    setIsCookieSettingsOpen(true);
  };

  const closeCookieSettings = () => {
    setIsCookieSettingsOpen(false);
  };

  return (
    <ModalContext.Provider
      value={{
        isBookDemoOpen,
        isGetStartedOpen,
        isCookieSettingsOpen,
        openBookDemo,
        closeBookDemo,
        openGetStarted,
        closeGetStarted,
        openCookieSettings,
        closeCookieSettings,
        selectedModule,
        currentRoute,
        navigateTo,
        lang,
        setLang,
        localize,
      }}
    >
      <I18nProvider lang={lang}>{children}</I18nProvider>
    </ModalContext.Provider>
  );
}

export function useModal() {
  const context = useContext(ModalContext);
  if (!context) {
    throw new Error('useModal must be used within a ModalProvider');
  }
  return context;
}
