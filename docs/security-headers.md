# Security headers for donorfit.com

Status (2026-12-01): **prepared and tested, not live.** The live site sends none of the five headers
(`npm run security:check` → 0/115 URLs). They can only go live after the hosting change below, which needs
access to the DNS at IONOS and a CDN or host account. Nothing in this repository can add them by itself.

## 1. Current hosting

| Item | Finding |
| --- | --- |
| DNS for donorfit.com | **IONOS** (nameservers `ns1063.ui-dns.org`, `ns1069.ui-dns.com`, `ns1070.ui-dns.biz`, `ns1117.ui-dns.de`) |
| donorfit.com | A/AAAA records → **GitHub Pages** (185.199.108–111.153). Deployed by `.github/workflows/pages.yaml` on every push to `main` |
| www.donorfit.com | CNAME → `mohamedtalha05.github.io` (GitHub Pages), redirects to https://donorfit.com/ |
| web.donorfit.com | CNAME → `mohamedtalha05.github.io`, valid certificate, but answers GitHub's "Site not found" 404 |
| app.donorfit.com | Google Cloud (34.117.21.134). Already sends its own HSTS (`max-age=31536000; includeSubDomains`), CSP, nosniff and `X-Frame-Options: DENY` |
| sandbox-backend.donorfit.com | Valid certificate; did not answer from outside (probably IP-restricted) |

**GitHub Pages cannot set response headers**, and HTML `<meta>` tags cannot replace them (browsers ignore HSTS,
nosniff and X-Frame-Options in meta tags, ignore `frame-ancestors` there, and have no report-only mode for a
meta CSP). The headers must be added by something in front of GitHub Pages, or by another host.

## 2. Header values

Single source: [`deploy/security-headers.json`](../deploy/security-headers.json). Every stage sends:

| Header | Value |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Strict-Transport-Security` | depends on the stage (below) |
| CSP (`…-Report-Only` in stage 1, then enforced) | `default-src 'self'; script-src 'self' 'sha256-lww8HwosfJmEisbbGaHBQfArU8Z0Y0H+xKQrAvyrv70='; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |

Why the CSP looks like this:

- The site only loads its own files plus Google Fonts. It has no third-party scripts, iframes, analytics or
  API calls. Links to the app, Calendly and the docs are ordinary navigation and are not restricted.
- `'sha256-lww8…'` is the one inline script, used on the redirect pages (`/en`, retired URLs). It comes from
  `REDIRECT_SCRIPT` in `scripts/prerender-routes.mjs`; **the build fails if the script and the hash drift apart.**
- `style-src 'unsafe-inline'` is needed for inline `style` attributes (image positions). They cannot run code.
- No `upgrade-insecure-requests`: everything already loads over HTTPS, HSTS covers upgrades, and browsers log
  a warning for it in report-only mode.
- JSON-LD blocks are data, not scripts, and are not affected. The contact form opens the visitor's email
  program in JavaScript and is not affected by `form-action`.

## 3. Hosting options

All three keep the current build. Pick one; each needs someone with the matching account.

### Option A (recommended): Cloudflare in front of GitHub Pages

Keeps GitHub Pages and the existing deploy workflow. Headers are managed in the Cloudflare dashboard.
Free plan is enough. **This moves the domain's DNS from IONOS to Cloudflare**, so every record (including
email: MX, SPF/DKIM/DMARC TXT records) must exist in Cloudflare before the switch.

1. Create a Cloudflare account and add the site `donorfit.com` (Free plan).
2. Compare the records Cloudflare imported with the full zone in IONOS (Domains & SSL → donorfit.com → DNS).
   Add anything missing, especially MX and TXT records. Keep these as they are today:
   - `donorfit.com` A 185.199.108.153, .109.153, .110.153, .111.153 and the four AAAA 2606:50c0:800X::153 → **Proxied**
   - `www` CNAME `mohamedtalha05.github.io` → **Proxied**
   - `app`, `sandbox-backend` and all mail-related records → **DNS only** (they are not part of this website)
3. SSL/TLS → Overview → mode **Full**. (Not "Flexible", which would loop. "Full (strict)" also works while
   GitHub's certificate is valid, but "Full" keeps working if GitHub's certificate renewal is delayed.)
4. Rules → Transform Rules → **Modify Response Header** → create rule "Security headers",
   when *Hostname equals donorfit.com*, **Set static** the five headers of stage 1 from
   `deploy/security-headers.json` (header name `Content-Security-Policy-Report-Only` in stage 1).
   Do **not** enable Cloudflare's own HSTS setting as well (SSL/TLS → Edge Certificates); one source only.
5. At IONOS, change the nameservers of donorfit.com to the two Cloudflare nameservers shown in step 1.
   (IONOS: Domains & SSL → donorfit.com → Nameserver → use custom nameservers.)
6. When Cloudflare shows the zone as active, run `npm run security:check` (should pass, stage 1).
7. GitHub repository → Settings → Pages: custom domain stays `donorfit.com`, "Enforce HTTPS" stays on.

### Option B: Netlify (keeps DNS at IONOS)

Only the website's own records change; email DNS stays untouched. Needs a deploy change: a Netlify site that
builds with `npm run build` and publishes `dist/`, plus a `dist/_headers` file generated from
`deploy/security-headers.json` (can be added to `scripts/prerender-routes.mjs` once this option is chosen).
DNS at IONOS: `donorfit.com` A → Netlify's load balancer IP (shown by Netlify), `www` CNAME → the Netlify site.
Check that `/pricing` (no trailing slash) and the 404 page behave as on GitHub Pages before switching.

### Option C: Firebase Hosting (keeps DNS at IONOS)

Fits if the team already manages app.donorfit.com in Google Cloud. Headers go in `firebase.json`
(`hosting.headers`), `"cleanUrls": true`, public directory `dist`. DNS at IONOS: TXT record for verification
and the A records Firebase shows. Same pre-switch checks as option B.

## 4. Rollout plan

| Stage (in `deploy/security-headers.json`) | When | CSP | HSTS |
| --- | --- | --- | --- |
| `1-monitor` | Day 0 | Report-only | `max-age=300` |
| `2-enforce` | After a clean monitoring week | Enforced | `max-age=86400` |
| `3-hsts-year` | One week after stage 2 without HTTPS issues | Enforced | `max-age=31536000` |
| `4-subdomains` | Only after the subdomain checklist below | Enforced | `max-age=31536000; includeSubDomains` |

At each stage: change the values at the CDN/host, then run
`npm run security:check -- --stage <stage>` and `npm run security:monitor`.

**Do not add `preload`** unless the domain should go on the browsers' HSTS preload list; that is hard to undo.

### Monitoring week (stage 1)

Report-only blocks nothing; browsers only log what enforcement would block. There is no report collector, so
monitoring is done with the crawl script, which sees the same violations a browser would:

1. Day 0, day 3 and day 7: `npm run security:monitor` (all sitemap pages plus redirects and the 404 page,
   desktop and mobile; exits with an error and lists every "would block" finding).
2. During the week, also click through the parts a crawl cannot: language switch, mobile menu, cookie
   settings, contact form, sign-up / log-in / demo links. Watch the browser console (DevTools) for messages
   starting with `[Report Only] Refused to …`.
3. If anything is reported, adjust the policy in `deploy/security-headers.json`, update the CDN, and restart
   the week. Move to stage 2 only after a clean week.
4. Optional: a report collector (for example a `report-uri` endpoint) would also capture what real visitors'
   browsers see, including extensions. Add `report-uri <endpoint>` to the CSP only if one is set up.

### Subdomain checklist before `includeSubDomains`

`includeSubDomains` makes browsers refuse plain HTTP on **every** `*.donorfit.com` name for a year.
Check the complete DNS zone at IONOS (not only the names below) and confirm each name that serves anything
works over HTTPS with a valid certificate:

- [x] donorfit.com, www.donorfit.com: HTTPS works, HTTP redirects to HTTPS
- [x] app.donorfit.com: HTTPS works (already sends includeSubDomains itself)
- [ ] web.donorfit.com: HTTPS certificate valid, but the name only shows GitHub's 404. Either remove the DNS
      record or point it at the site; `public/CNAME` still says `web.donorfit.com` but the site is served at
      donorfit.com
- [ ] sandbox-backend.donorfit.com: valid certificate, not reachable from outside; confirm with the app team
- [ ] Every other name in the IONOS zone (mail, autodiscover, verification records do not matter; anything
      opened in a browser does)

## 5. Tested (2026-12-01, local server sending the stage-1 headers)

- `npm run security:check -- --url http://localhost:… --stage 1-monitor`: all five headers on 115/115 URLs
  (every sitemap page in both languages, redirect pages, 404, script, stylesheet, image, text files)
- `npm run security:monitor`: 216 page loads (108 URLs, desktop and mobile), no CSP violations, script errors
  or broken images. A deliberately broken policy (no Google Fonts) was reported on all 216 loads, so the crawl
  does catch violations
- Earlier the same policy was **enforced** across all pages at desktop and mobile size with no violations,
  no broken images and the app running on every page
- The build fails if the redirect script and the CSP hash no longer match

## 6. Commands

```
npm run security:check                         # live site, stage 1
npm run security:check -- --stage 2-enforce    # live site, a later stage
npm run security:monitor                       # CSP crawl of the live site (needs Chrome)
curl -sI https://donorfit.com/ | grep -iE "strict-transport|content-security|x-content-type|x-frame|referrer-policy"
```
