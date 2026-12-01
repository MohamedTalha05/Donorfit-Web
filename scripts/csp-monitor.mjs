#!/usr/bin/env node
/**
 * CSP monitoring crawl: loads every page of a deployed site in headless Chrome, at desktop and mobile size,
 * and reports what the Content-Security-Policy blocks or would block. Browsers fire the same
 * "securitypolicyviolation" event for Content-Security-Policy-Report-Only, so this shows what enforcing the
 * policy would break before it is enforced. Also reports script errors, failed requests and broken images.
 *
 *   npm run security:monitor                                  # https://donorfit.com
 *   npm run security:monitor -- --url http://localhost:4322
 *   CHROME_PATH=/path/to/chrome npm run security:monitor
 *
 * Needs Google Chrome or Chromium (found automatically on Linux, macOS and Windows, or set CHROME_PATH).
 * Exits with code 1 when anything was found. Only uses Node built-ins (Node 22+ for WebSocket).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const BASE = arg('url', 'https://donorfit.com').replace(/\/$/, '');

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const local = process.env.LOCALAPPDATA ?? '';
  const candidates = [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(local, 'Google/Chrome/Application/chrome.exe'),
  ];
  // Playwright's downloaded Chromium, if present.
  const pw = path.join(local || path.join(os.homedir(), '.cache'), 'ms-playwright');
  if (fs.existsSync(pw)) for (const d of fs.readdirSync(pw).filter((d) => d.startsWith('chromium-')).sort().reverse()) candidates.push(path.join(pw, d, 'chrome-win64/chrome.exe'), path.join(pw, d, 'chrome-linux/chrome'));
  const hit = candidates.find((c) => fs.existsSync(c));
  if (!hit) throw new Error('Chrome not found. Set CHROME_PATH.');
  return hit;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'csp-monitor-'));
const chrome = spawn(findChrome(), ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });

let target;
for (let i = 0; i < 80 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* starting */ }
  if (!target) await sleep(250);
}
if (!target) throw new Error('Chrome did not start');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
let events = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') events.push('script error: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).split('\n')[0]);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') events.push('console error: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/status of 404/.test(m.params.entry.text)) events.push(`${m.params.entry.source}: ${m.params.entry.text.slice(0, 200)}`);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
// Record violations (enforced and report-only) as the page sees them.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push((e.disposition==='report'?'would block':'blocked')+' '+e.effectiveDirective+': '+(e.blockedURI||'inline')+(e.sourceFile?' ('+e.sourceFile.split('/').pop()+':'+e.lineNumber+')':'')))`,
});

const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
const pages = [...sitemap.matchAll(/<loc>https:\/\/donorfit\.com([^<]*)<\/loc>/g)].map((m) => m[1] || '/');
const extra = ['/en', '/en/?utm_source=csp-check#faq', '/solutions/ngos', '/does-not-exist-csp-check'];
const findings = [];
let visited = 0;

for (const [device, width, height, mobile] of [['desktop', 1440, 900, false], ['mobile', 390, 844, true]]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  for (const u of [...pages, ...extra]) {
    events = [];
    await send('Page.navigate', { url: BASE + u });
    await sleep(1800);
    // Scroll so lazy images and late scripts load.
    await evaluate(`(async()=>{for(let y=0;y<document.body.scrollHeight;y+=700){scrollTo(0,y);await new Promise(r=>setTimeout(r,50))}scrollTo(0,0);await new Promise(r=>setTimeout(r,300))})()`);
    const r = JSON.parse((await evaluate(`JSON.stringify({ path: location.pathname + location.search, csp: window.__csp || [],
      broken: [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.currentSrc.split('/').pop()),
      app: !!document.querySelector('#root')?.childElementCount })`)) ?? '{}');
    const issues = [...(r.csp ?? []), ...events, ...(r.broken ?? []).map((b) => 'broken image: ' + b), ...(r.app ? [] : ['page content missing'])];
    visited++;
    if (issues.length) findings.push(`${device} ${u} -> ${r.path}\n    ${[...new Set(issues)].join('\n    ')}`);
  }
}
ws.close();
chrome.kill();

console.log(`CSP monitoring crawl of ${BASE}: ${visited} page loads (${pages.length + extra.length} URLs, desktop and mobile)\n`);
if (findings.length) {
  console.log(`${findings.length} page load(s) with findings:\n`);
  for (const f of findings) console.log(f);
  process.exit(1);
}
console.log('No CSP violations, script errors or broken images.');
