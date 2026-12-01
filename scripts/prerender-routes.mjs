#!/usr/bin/env node
/**
 * Post-build step for static hosting (GitHub Pages has no server-side rewrites).
 *
 * For every URL in public/sitemap.xml (English and /de German) this writes
 * dist/<path>/index.html — a copy of the SPA shell whose <head> already carries
 * the right language, title, description, canonical and hreflang tags. Deep links
 * and refreshes then return HTTP 200 with crawlable metadata instead of a 404.
 * Each page carries its full rendered HTML (src/entry-server.tsx, built to build/ssr) so crawlers that do
 * not run JavaScript read the content, plus schema.org JSON-LD (Organization, WebSite, WebPage/FAQPage,
 * BreadcrumbList, SoftwareApplication, BlogPosting). It also writes dist/llms.txt and dist/404.html so
 * unknown URLs still load the app's own 404 page.
 *
 * Blog articles come from the static file src/data/blogPosts.ts. Each article is
 * prerendered for the languages it is written in, with Open Graph article tags and
 * schema.org BlogPosting data, and is added to dist/sitemap.xml automatically.
 *
 * Usage: runs automatically after `vite build` (see package.json "build").
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const SITE = 'https://donorfit.com';
const LANGS = ['en', 'de'];
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

// One identical inline script on every redirect page: it goes to the canonical URL's path and keeps query and
// hash. Being identical, it is allowed by a single hash in the Content-Security-Policy (see docs/security-headers.md).
const REDIRECT_SCRIPT = `<script>location.replace(new URL(document.querySelector('link[rel="canonical"]').href).pathname + location.search + location.hash);</script>`;
{
  // The CSP in deploy/security-headers.json allows this script by its hash. Fail the build if they drift apart,
  // otherwise an enforced CSP would silently stop every redirect page from keeping query strings.
  const body = REDIRECT_SCRIPT.replace(/^<script>|<\/script>$/g, '');
  const hash = `'sha256-${crypto.createHash('sha256').update(body).digest('base64')}'`;
  const { csp } = readJson('deploy/security-headers.json');
  if (!csp.includes(hash)) throw new Error(`deploy/security-headers.json: CSP script-src must include ${hash} (redirect script changed)`);
}

const shell = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');

// Page HTML from the server build of the app (src/entry-server.tsx, built to build/ssr by npm run build).
// Crawlers that do not run JavaScript (most AI search bots) read the full page; browsers hydrate it.
const { render: renderApp } = await import(pathToFileURL(path.join(root, 'build', 'ssr', 'entry-server.js')).href);
const sitemap = fs.readFileSync(path.join(root, 'public', 'sitemap.xml'), 'utf8');
const urls = [...new Set([...sitemap.matchAll(/<loc>https:\/\/donorfit\.com([^<]*)<\/loc>/g)].map((m) => m[1] || '/'))];

const seo = { en: readJson('src/locales/en/seo.json'), de: readJson('src/locales/de/seo.json') };
const products = { en: readJson('src/locales/en/products.json'), de: readJson('src/locales/de/products.json') };

const parse = (p) => (p === '/de' || p.startsWith('/de/') ? { lang: 'de', route: p.slice(3) || '/' } : { lang: 'en', route: p });
const localize = (route, lang) => (lang === 'en' ? route : route === '/' ? '/de' : `/de${route}`);

/* ------------------------------------------------------------------ */
/* Blog articles (src/data/blogPosts.ts, compiled with esbuild so any  */
/* Node version can read it)                                           */
/* ------------------------------------------------------------------ */

const blogSource = fs.readFileSync(path.join(root, 'src', 'data', 'blogPosts.ts'), 'utf8');
const { code: blogCode } = await transform(blogSource, { loader: 'ts', format: 'esm' });
const { BLOG_POSTS } = await import(`data:text/javascript;base64,${Buffer.from(blogCode).toString('base64')}`);

const postFor = (route) => (route.startsWith('/blog/') ? BLOG_POSTS.find((p) => p.slug === route.slice('/blog/'.length)) : undefined);

/** Article URLs not yet in public/sitemap.xml (added to the built sitemap below). */
const blogUrls = [];
for (const post of BLOG_POSTS) {
  for (const lang of LANGS) {
    const p = localize(`/blog/${post.slug}`, lang);
    if (post[lang] && !urls.includes(p)) {
      urls.push(p);
      blogUrls.push({ path: p, post });
    }
  }
}

/** Absolute URL of a built image from src/assets/images (Vite emits it as dist/assets/<name>-<hash>.<ext>). */
const assetFiles = fs.readdirSync(path.join(dist, 'assets'));
function builtImage(imagePath) {
  const { name, ext } = path.parse(imagePath);
  const hit = assetFiles.find((f) => f.endsWith(ext) && f.startsWith(`${name}-`) && /^[\w-]{8}$/.test(f.slice(name.length + 1, -ext.length)));
  return hit ? `${SITE}/assets/${hit}` : undefined;
}

/* ------------------------------------------------------------------ */

/** "<title> | Donorfit Blog", or the shorter "| Donorfit" suffix when the full one would exceed ~65 characters. */
const blogTitle = (title) => (title.length + 16 <= 65 ? `${title} | Donorfit Blog` : `${title} | Donorfit`);

/** Same precedence as src/components/SEOHead.tsx. */
function metaFor(route, lang) {
  const slug = route === '/water-for-all' ? 'water-well' : route.slice(1);
  const productSeo = products[lang]?.pages?.[slug]?.seo;
  if (productSeo?.title) return productSeo;
  const text = postFor(route)?.[lang];
  if (text) return { title: text.seoTitle ?? blogTitle(text.title), description: text.metaDescription ?? text.excerpt };
  return seo[lang].routes[route] ?? seo[lang].routes['/'];
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** Plain text for structured data: German copy contains invisible soft hyphens (scripts/soft-hyphenate-de.mjs). */
const plain = (s) => String(s).replace(/\u00ad/g, '');
const blogStrings = { en: readJson('src/locales/en/blog.json'), de: readJson('src/locales/de/blog.json') };

/* ------------------------------------------------------------------ */
/* Structured data (schema.org JSON-LD), one @graph per page            */
/* ------------------------------------------------------------------ */

const ORG_ID = `${SITE}/#organization`;
const SITE_ID = `${SITE}/#website`;
const APP_ID = `${SITE}/#software`;

/** Short page name for breadcrumbs: the part of the title before " | ", " – ", " — " or ": ". */
const shortName = (title) => plain(title).split(/ \| | – | — |: /)[0].trim();

/** Organization and WebSite: the facts every page refers to. */
function siteNodes(lang) {
  const s = seo[lang].schema;
  return [
    {
      '@type': 'Organization',
      '@id': ORG_ID,
      name: 'Donorfit',
      legalName: 'MYFUNDBOX GmbH',
      url: `${SITE}/`,
      logo: { '@type': 'ImageObject', url: `${SITE}/donorfit-logo.png` },
      description: s.organization,
      address: { '@type': 'PostalAddress', streetAddress: 'Porsche Strasse 2c', postalCode: '38440', addressLocality: 'Wolfsburg', addressCountry: 'DE' },
      contactPoint: { '@type': 'ContactPoint', contactType: 'customer support', email: 'marketing@donorfit.com', availableLanguage: ['en', 'de'] },
    },
    { '@type': 'WebSite', '@id': SITE_ID, url: `${SITE}/`, name: 'Donorfit', inLanguage: ['en', 'de'], publisher: { '@id': ORG_ID } },
  ];
}

/** The product itself, with the pricing model (0% fees for organisations, optional donor contribution). */
function appNode(lang) {
  const s = seo[lang].schema;
  return {
    '@type': 'SoftwareApplication',
    '@id': APP_ID,
    name: 'Donorfit',
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: s.appCategory,
    operatingSystem: 'Web',
    url: `${SITE}${localize('/', lang)}`,
    description: s.app,
    featureList: s.features,
    publisher: { '@id': ORG_ID },
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR', url: `${SITE}${localize('/pricing', lang)}`, description: s.offer },
  };
}

const PAGE_TYPES = { '/about': 'AboutPage', '/contact': 'ContactPage', '/blog': 'CollectionPage', '/integrations': 'CollectionPage' };
/** Routes that describe the product itself (they carry the SoftwareApplication node). */
const APP_ROUTES = new Set(['/', '/pricing', '/donations']);

function breadcrumb(route, lang, title, pageUrl) {
  if (route === '/') return undefined;
  const crumbs = [{ name: seo[lang].schema.home, url: `${SITE}${localize('/', lang)}` }];
  const parent = route.startsWith('/integrations/') ? '/integrations' : route.startsWith('/blog/') ? '/blog' : undefined;
  if (parent) crumbs.push({ name: shortName(seo[lang].routes[parent].title), url: `${SITE}${localize(parent, lang)}` });
  const postTitle = postFor(route)?.[lang]?.title;
  crumbs.push({ name: postTitle ? plain(postTitle) : shortName(title), url: pageUrl });
  return {
    '@type': 'BreadcrumbList',
    '@id': `${pageUrl}#breadcrumb`,
    itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.url })),
  };
}

function structuredData(route, lang, title, description, pageUrl, faqs) {
  const post = postFor(route);
  const crumbs = breadcrumb(route, lang, title, pageUrl);
  const page = {
    // FAQPage is a kind of WebPage; used where the page shows questions with answers.
    '@type': faqs.length ? 'FAQPage' : PAGE_TYPES[route] ?? 'WebPage',
    '@id': `${pageUrl}#webpage`,
    url: pageUrl,
    name: plain(title),
    description: plain(description),
    inLanguage: lang,
    isPartOf: { '@id': SITE_ID },
    publisher: { '@id': ORG_ID },
    ...(crumbs ? { breadcrumb: { '@id': crumbs['@id'] } } : {}),
    ...(APP_ROUTES.has(route) ? { about: { '@id': APP_ID } } : {}),
    ...(faqs.length
      ? { mainEntity: faqs.map((f) => ({ '@type': 'Question', name: plain(f.question), acceptedAnswer: { '@type': 'Answer', text: plain(f.answer) } })) }
      : {}),
  };
  const graph = [...siteNodes(lang), page];
  if (APP_ROUTES.has(route)) graph.push(appNode(lang));
  if (crumbs) graph.push(crumbs);
  if (post?.[lang]) {
    const image = builtImage(post.featuredImage);
    graph.push({
      '@type': 'BlogPosting',
      '@id': `${pageUrl}#article`,
      headline: plain(post[lang].title),
      description: plain(description),
      image: image ? [image] : undefined,
      datePublished: post.publishedDate,
      dateModified: post.updatedDate ?? post.publishedDate,
      inLanguage: lang,
      mainEntityOfPage: { '@id': `${pageUrl}#webpage` },
      author: { '@type': 'Organization', name: post.author ?? blogStrings[lang].ui.post.defaultAuthor, url: `${SITE}/` },
      publisher: { '@id': ORG_ID },
    });
  }
  return `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>`;
}

function articleTags(post) {
  const image = builtImage(post.featuredImage);
  return [
    `<meta property="og:type" content="article" />`,
    ...(image ? [`<meta property="og:image" content="${image}" />`, `<meta name="twitter:image" content="${image}" />`] : []),
    `<meta property="article:published_time" content="${post.publishedDate}" />`,
  ];
}

async function render(route, lang) {
  const { title, description } = metaFor(route, lang);
  const url = (l) => `${SITE}${localize(route, l)}`;
  const post = postFor(route);
  const langs = post ? LANGS.filter((l) => post[l]) : LANGS;
  const app = await renderApp(localize(route, lang));
  let html = shell
    .replace(/<html([^>]*)\blang="[^"]*"/, `<html$1lang="${lang}"`)
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`)
    // Social crawlers need absolute image URLs.
    .replace(/(<meta\s+(?:property="og:image"|name="twitter:image")\s+content=")\//g, `$1${SITE}/`)
    // Drop tags SEOHead manages, then add the per-route set.
    .replace(/\s*<meta\s+name="description"[^>]*>/gi, '')
    .replace(/\s*<meta\s+property="og:(title|description|url|locale)"[^>]*>/gi, '')
    .replace(/\s*<link\s+rel="canonical"[^>]*>/gi, '')
    .replace(/\s*<link\s+rel="alternate"\s+hreflang="[^"]*"[^>]*>/gi, '');
  if (post) html = html.replace(/\s*<meta\s+(?:property="og:(?:type|image)"|name="twitter:image")[^>]*>/gi, '');
  const head = [
    `<meta name="description" content="${esc(description)}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${url(lang)}" />`,
    `<meta property="og:locale" content="${lang === 'de' ? 'de_DE' : 'en_GB'}" />`,
    `<link rel="canonical" href="${url(lang)}" />`,
    ...langs.map((l) => `<link rel="alternate" hreflang="${l}" href="${url(l)}" />`),
    `<link rel="alternate" hreflang="x-default" href="${url(langs.includes('en') ? 'en' : langs[0])}" />`,
    ...(post ? articleTags(post) : []),
    structuredData(route, lang, title, description, url(lang), app.faqs),
  ].map((l) => `    ${l}`).join('\n');
  if (!html.includes('<div id="root"></div>')) throw new Error('index.html: <div id="root"></div> not found');
  // The rendered page goes inside #root; the browser hydrates it (src/main.tsx).
  return html.replace('</head>', `${head}\n  </head>`).replace('<div id="root"></div>', () => `<div id="root">${app.html}</div>`);
}

let written = 0;
const pages = []; // for llms.txt
for (const p of urls) {
  const { lang, route } = parse(p);
  const html = await render(route, lang);
  pages.push({ path: p, lang, route, ...metaFor(route, lang) });
  if (p === '/') {
    fs.writeFileSync(path.join(dist, 'index.html'), html);
  } else {
    const dir = path.join(dist, ...p.split('/').filter(Boolean));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    // GitHub Pages answers /pricing with a 301 to /pricing/ when only pricing/index.html exists.
    // A sibling pricing.html is served directly at /pricing, so canonical URLs (no trailing slash) return 200.
    fs.writeFileSync(`${dir}.html`, html);
  }
  written++;
}

// Sitemap: append blog articles that are not listed in public/sitemap.xml.
if (blogUrls.length) {
  const entries = blogUrls.map(({ path: p, post }) => {
    const route = parse(p).route;
    const alternates = LANGS.filter((l) => post[l]).map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${SITE}${localize(route, l)}" />`);
    return [
      '  <url>',
      `    <loc>${SITE}${p}</loc>`,
      `    <lastmod>${post.updatedDate ?? post.publishedDate}</lastmod>`,
      '    <changefreq>monthly</changefreq>',
      '    <priority>0.6</priority>',
      ...alternates,
      '  </url>',
    ].join('\n');
  });
  fs.writeFileSync(path.join(dist, 'sitemap.xml'), sitemap.replace('</urlset>', `${entries.join('\n')}\n</urlset>`));
}


// Retired URLs (src/data/redirects.ts): GitHub Pages cannot send 301s, so each old URL gets a tiny
// page with a canonical link to the new URL, an instant meta refresh and a JS fallback. Search engines
// treat this as a permanent redirect; visitors land on the new page with query and hash kept.
const redirectSource = fs.readFileSync(path.join(root, 'src', 'data', 'redirects.ts'), 'utf8');
const { code: redirectCode } = await transform(redirectSource, { loader: 'ts', format: 'esm' });
const { LEGACY_ROUTE_REDIRECTS } = await import(`data:text/javascript;base64,${Buffer.from(redirectCode).toString('base64')}`);
let redirects = 0;
for (const [from, to] of Object.entries(LEGACY_ROUTE_REDIRECTS)) {
  for (const lang of LANGS) {
    const src = localize(from, lang);
    const target = `${SITE}${localize(to, lang)}`;
    const html = `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <title>${lang === 'de' ? 'Seite verschoben' : 'Page moved'} | Donorfit</title>
    <link rel="canonical" href="${target}" />
    <meta name="robots" content="noindex, follow" />
    <meta http-equiv="refresh" content="0; url=${target}" />
    ${REDIRECT_SCRIPT}
  </head>
  <body>
    <p><a href="${target}">${target}</a></p>
  </body>
</html>
`;
    const dir = path.join(dist, ...src.split('/').filter(Boolean));
    if (fs.existsSync(path.join(dir, 'index.html'))) continue; // never overwrite a real page
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    fs.writeFileSync(`${dir}.html`, html);
    redirects++;
  }
}
console.log(`prerender-routes: wrote ${redirects} redirect pages for retired URLs`);

// English lives at "/" (no prefix), but visitors and links also try "/en". GitHub Pages cannot send a
// 301/308, so /en and /en/ get the same canonical + meta-refresh redirect page pointing at the English
// homepage, keeping query and hash. Deeper "/en/…" URLs are mapped by the router (ModalContext).
{
  const target = `${SITE}/`;
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Donorfit</title>
    <link rel="canonical" href="${target}" />
    <meta name="robots" content="noindex, follow" />
    <meta http-equiv="refresh" content="0; url=${target}" />
    ${REDIRECT_SCRIPT}
  </head>
  <body>
    <p><a href="${target}">${target}</a></p>
  </body>
</html>
`;
  const dir = path.join(dist, 'en');
  if (fs.existsSync(path.join(dir, 'index.html'))) throw new Error('dist/en/index.html already exists; refusing to overwrite');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html); // serves /en/
  fs.writeFileSync(`${dir}.html`, html); // serves /en
  console.log('prerender-routes: wrote /en redirect to the English homepage');
}

// llms.txt (https://llmstxt.org): a plain-text guide for AI tools to the site's key public pages. Titles and
// descriptions come from the same SEO data as the pages, so it stays in sync with the site.
{
  const en = Object.fromEntries(pages.filter((p) => p.lang === 'en').map((p) => [p.route, p]));
  const de = Object.fromEntries(pages.filter((p) => p.lang === 'de').map((p) => [p.route, p]));
  const line = (p) => `- [${plain(p.title).replace(/ \| Donorfit( Blog)?$/, '')}](${SITE}${p.path}): ${plain(p.description)}`;
  const section = (title, routes, from = en) => {
    const items = routes.map((r) => from[r]).filter(Boolean);
    return items.length ? [`## ${title}`, '', ...items.map(line), ''] : [];
  };
  const posts = pages.filter((p) => p.lang === 'en' && p.route.startsWith('/blog/')).map((p) => p.route);
  const txt = [
    '# Donorfit',
    '',
    '> Donorfit is a web-based fundraising and donor management platform for nonprofit organisations: NGOs, charities, foundations, sponsorship organisations and membership associations. It is provided by MYFUNDBOX GmbH, Wolfsburg, Germany. The website is available in English (https://donorfit.com/) and German (https://donorfit.com/de).',
    '',
    'Key facts:',
    '',
    '- Pricing: organisations pay 0% platform fees and 0% transaction fees. Donors can add an optional contribution at checkout to support Donorfit. It is never preselected, it is paid on top of the donation, and donors can decline it and still complete their donation. Optional add-on modules (Membership, Sponsorship, MoneyPool, Water for All, Qurbani, Recurring Subscription) are priced separately.',
    '- Payments are processed by the payment gateway the organisation connects. Integrated gateways: Stripe, PayPal, GoCardless, Mollie, Micropayment, Payrexx (Switzerland, e.g. TWINT and PostFinance) and Razorpay (India, e.g. UPI, netbanking, cards and wallets). Which payment methods, countries and currencies are available depends on the provider and the organisation\'s account.',
    '- Recurring donations: monthly and annual giving with automated collection, where the organisation\'s setup and payment provider support recurring payments.',
    '- Sign up: https://app.donorfit.com/signup',
    '- Book a demo: https://calendly.com/donorfit/30min',
    '- Product documentation: https://docs.myfundbox.com/',
    '',
    ...section('Products', ['/donations', '/recurring-management', '/membership', '/sponsorship', '/orphan-sponsorship', '/money-pool', '/water-for-all', '/qurbani', '/donor-portal', '/campaign-management', '/reporting-and-insights']),
    ...section('Pricing and answers', ['/pricing', '/faqs', '/security']),
    ...section('Payment gateways and integrations', ['/payment-gateways', '/integrations', ...Object.keys(en).filter((r) => r.startsWith('/integrations/'))]),
    ...section('Solutions by organisation type', Object.keys(en).filter((r) => r.startsWith('/solutions/'))),
    ...section('Company', ['/', '/about', '/contact', '/partners']),
    ...section('Resources', ['/blog', '/guides', '/case-studies', ...posts]),
    ...section('Deutsch (German pages)', ['/', '/donations', '/pricing', '/faqs', '/payment-gateways', '/integrations', '/membership', '/sponsorship', '/money-pool', '/water-for-all', '/qurbani', '/donor-portal', '/about', '/contact'], de),
    ...section('Optional', ['/privacy-policy', '/terms', '/refund-policy', '/cookie-policy', '/impressum', '/accessibility']),
  ].join('\n');
  fs.writeFileSync(path.join(dist, 'llms.txt'), txt);
  console.log(`prerender-routes: wrote llms.txt (${txt.split('\n').filter((l) => l.startsWith('- [')).length} links)`);
}

// Unknown URLs: GitHub Pages serves 404.html (status 404) — the app renders its own not-found page.
fs.writeFileSync(
  path.join(dist, '404.html'),
  shell
    .replace(/<title>[\s\S]*?<\/title>/, '<title>Page not found | Donorfit</title>')
    .replace('</head>', '    <meta name="robots" content="noindex" />\n  </head>'),
);
console.log(`prerender-routes: wrote ${written} route shells (+404.html) to dist/, including ${BLOG_POSTS.length} blog articles`);
