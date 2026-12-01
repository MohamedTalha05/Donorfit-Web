/**
 * Build-time renderer (see scripts/prerender-routes.mjs): renders a route to static HTML so search engines
 * and AI crawlers that do not run JavaScript still read the page content. Browsers hydrate it (src/main.tsx).
 */
import { prerender } from 'react-dom/static';
import App from './App.tsx';
import { loadLang, parsePath } from './i18n/index.tsx';
import { startFaqCollection, takeFaqs, type FaqEntry } from './seo/faqSchema.ts';

export async function render(pathname: string): Promise<{ html: string; faqs: FaqEntry[] }> {
  await loadLang(parsePath(pathname).lang);
  startFaqCollection();
  // React normally moves large sections into hidden blocks at the end of the document for streaming.
  // A static file has nothing to stream, and crawlers may skip hidden blocks, so keep everything in place.
  const { prelude } = await prerender(<App initialPath={pathname} />, { progressiveChunkSize: Number.MAX_SAFE_INTEGER });
  const html = await new Response(prelude).text();
  const pending = html.indexOf('<template id="B:');
  if (pending >= 0) throw new Error(`${pathname}: page content was not rendered inline, near: ${html.slice(Math.max(0, pending - 300), pending)}`);
  return { html, faqs: takeFaqs() };
}
