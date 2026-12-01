import { createRoot, hydrateRoot } from 'react-dom/client';
import App from './App.tsx';
import { LANG_STORAGE_KEY, loadLang, parsePath } from './i18n/index.tsx';
import './index.css';

const root = document.getElementById('root')!;

/** The language the app will show: the URL's, except that a visitor who chose German keeps it (see ModalContext). */
function startLang() {
  const urlLang = parsePath(window.location.pathname).lang;
  try {
    if (urlLang === 'en' && window.localStorage.getItem(LANG_STORAGE_KEY) === 'de') return 'de';
  } catch {
    /* storage unavailable */
  }
  return urlLang;
}

const lang = startLang();

// Pages built by scripts/prerender-routes.mjs already contain their HTML (readable without JavaScript), so the
// app attaches to it instead of drawing it again. When the visitor will see another language than the HTML was
// built in, or the page has no prebuilt HTML (404 page, dev server), the app draws the page itself.
loadLang(lang).then(() => {
  if (root.hasChildNodes() && document.documentElement.lang === lang) {
    hydrateRoot(root, <App />);
  } else {
    // Prebuilt structured data describes the page in the HTML's language, not the one shown now.
    if (root.hasChildNodes()) document.head.querySelectorAll('script[type="application/ld+json"]').forEach((el) => el.remove());
    root.replaceChildren();
    createRoot(root).render(<App />);
  }
});
