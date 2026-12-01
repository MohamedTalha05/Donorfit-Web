#!/usr/bin/env node
/**
 * Verifies the security headers of a deployed site against deploy/security-headers.json.
 *
 * Fetches every URL in the site's sitemap plus redirect pages, the 404 page, a script, a stylesheet, an image
 * and the text files, and checks each response for the five headers of the chosen rollout stage.
 * Also checks that HTTP redirects to HTTPS and that no page sets a CSP through a <meta> tag.
 *
 *   npm run security:check                               # https://donorfit.com, stage 1-monitor
 *   npm run security:check -- --stage 2-enforce
 *   npm run security:check -- --url http://localhost:4322 --stage 1-monitor
 *
 * Exits with code 1 when any check fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const BASE = arg('url', 'https://donorfit.com').replace(/\/$/, '');
const STAGE = arg('stage', '1-monitor');
const config = JSON.parse(fs.readFileSync(path.join(root, 'deploy', 'security-headers.json'), 'utf8'));
const stage = config.stages[STAGE];
if (!stage) throw new Error(`Unknown stage "${STAGE}". Stages: ${Object.keys(config.stages).join(', ')}`);

const expected = {
  ...config.headers,
  'Strict-Transport-Security': stage['Strict-Transport-Security'],
  [stage.cspHeader]: config.csp,
};
const otherCsp = stage.cspHeader === 'Content-Security-Policy' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
const isHttps = BASE.startsWith('https:');

/* URLs to check ----------------------------------------------------------- */
const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
const pages = [...sitemap.matchAll(/<loc>https:\/\/donorfit\.com([^<]*)<\/loc>/g)].map((m) => m[1] || '/');
if (!pages.length) throw new Error(`No URLs found in ${BASE}/sitemap.xml`);
const home = await (await fetch(`${BASE}/`)).text();
const asset = (re) => home.match(re)?.[1];
const urls = [
  ...pages,
  '/en', '/en/', '/solutions/ngos', '/de/solutions/ngos', // redirect pages
  '/does-not-exist-security-check', // 404 page
  '/robots.txt', '/llms.txt', '/sitemap.xml',
  asset(/<script[^>]+src="(\/assets\/[^"]+\.js)"/),
  asset(/<link[^>]+href="(\/assets\/[^"]+\.css)"/),
  asset(/<img[^>]+src="(\/assets\/[^"]+\.webp)"/),
].filter(Boolean);

/* Checks ------------------------------------------------------------------ */
const failures = [];
const tally = Object.fromEntries(Object.keys(expected).map((h) => [h, 0]));

async function check(u) {
  const res = await fetch(BASE + u, { redirect: 'manual' });
  const got = (h) => res.headers.get(h);
  for (const [h, value] of Object.entries(expected)) {
    if (h === 'Strict-Transport-Security' && !isHttps) { tally[h]++; continue; } // browsers ignore HSTS over HTTP
    if (got(h) === value) tally[h]++;
    else failures.push(`${u} [${res.status}]: ${h} ${got(h) == null ? 'missing' : `is "${got(h).slice(0, 80)}"`}`);
  }
  if (got(otherCsp)) failures.push(`${u}: unexpected ${otherCsp} header for stage ${STAGE}`);
  if ((got('content-type') ?? '').includes('text/html')) {
    const html = await res.text();
    if (/<meta[^>]+http-equiv=["']?content-security-policy/i.test(html)) failures.push(`${u}: CSP set in a <meta> tag`);
  }
}
for (let i = 0; i < urls.length; i += 8) await Promise.all(urls.slice(i, i + 8).map(check));

if (isHttps) {
  const http = await fetch(BASE.replace('https:', 'http:') + '/', { redirect: 'manual' });
  const loc = http.headers.get('location') ?? '';
  if (!(http.status === 301 || http.status === 308) || !loc.startsWith('https://')) failures.push(`http:// does not redirect to https:// (status ${http.status}, location "${loc}")`);
}

/* Report ------------------------------------------------------------------ */
console.log(`Security headers on ${BASE} (stage ${STAGE}), ${urls.length} URLs\n`);
for (const [h, n] of Object.entries(tally)) console.log(`${n === urls.length ? 'PASS' : 'FAIL'}  ${h.padEnd(36)} ${n}/${urls.length}`);
if (failures.length) {
  console.log(`\n${failures.length} problem(s):`);
  const shown = failures.slice(0, 40);
  for (const f of shown) console.log(`  - ${f}`);
  if (failures.length > shown.length) console.log(`  … and ${failures.length - shown.length} more`);
  process.exit(1);
}
console.log('\nAll checks passed.');
