/**
 * Collects the FAQs a page actually renders, so the build can describe them as schema.org FAQPage data
 * (scripts/prerender-routes.mjs). Only active during build-time rendering; in the browser it does nothing.
 */
export type FaqEntry = { question: string; answer: string };

let collected: FaqEntry[] | null = null;

/** Called by the build renderer before a page is rendered. */
export function startFaqCollection() {
  collected = [];
}

/** Called by the build renderer after a page is rendered: the page's FAQs, without duplicates. */
export function takeFaqs(): FaqEntry[] {
  const seen = new Set<string>();
  const out = (collected ?? []).filter((f) => f.question && f.answer && !seen.has(f.question) && seen.add(f.question));
  collected = null;
  return out;
}

/** Register the FAQs a component shows (call during render, with the same list it displays). */
export function registerFaqs(items: FaqEntry[] | undefined) {
  if (collected && items) collected.push(...items);
}
