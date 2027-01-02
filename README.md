# DevForge

A web development workbench that lives in Chrome's side panel. DevForge sits next to the page you
are working on and gives you an inspector, a page builder, a network layer you can intercept and
rewrite, Core Web Vitals profiling, a DOM mutation timeline, storage editing and design-token
extraction. Everything runs in your browser. There are no accounts, servers or analytics.

## Why DevForge

Chrome DevTools is the reference, and DevForge does not try to replace it. It covers the work
that DevTools makes slow: mocking an API response without a proxy, seeing which element caused
your LCP, exporting a component with its computed styles, or turning a site's colours into
design tokens. DevForge is a Manifest V3 extension. It asks for access to all sites so it works on
any page without a prompt, Settings can limit it to sites you list, and it only injects code into a
page when you use a tool on that page.

## Install

Install DevForge from the [Chrome Web Store](https://chromewebstore.google.com/detail/devforge-web-dev-workbenc/ofeflmhckkgemcpfkmieekiojoopdgae)
and click **Add to Chrome**. Pin it, then open it with the toolbar icon or `Ctrl+Shift+Y`
(`Cmd+Shift+Y` on macOS). Press `Ctrl+Shift+U` to pick an element.

You can also install it from source or from a release ZIP:

1. Download the latest release ZIP from the Releases page (or clone this repository) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder (the one that contains `manifest.json`).
4. Pin DevForge and open it with the toolbar icon or `Ctrl+Shift+Y` (`Cmd+Shift+Y` on macOS).
   Press `Ctrl+Shift+U` to pick an element.

Chrome 116 or newer is required. Release notes are in [CHANGELOG.md](CHANGELOG.md).

## Panels

The panels are grouped the way you would move through a debugging session.

### Start

| Panel | What it does |
| --- | --- |
| Home | Shows whether DevForge can work on the current page, status cards (site access, Owner session, this site's security trend, this page's performance, on-device AI, stored data), one-click entry points for the common jobs and your recent Workspace items. The panel opens here. |
| Guide | A manual inside the panel, written in plain English. It has the first five minutes, one card for every panel (what it does, three steps, what it cannot do), common problems, what stays on your computer, shortcuts and a glossary. |

### Inspect and style

| Panel | What it does |
| --- | --- |
| Inspect | Element picker, DOM tree, selectors, box model and accessibility info. Includes a component inspector for React, Vue 2/3, Svelte and Angular (dev mode), quick edits with undo/redo, and a layout X-ray. |
| CSS | Matched rules, computed styles and live edits that are checked before they are applied. Emulates `:hover`/`:focus` without the debugger permission. |
| Tokens | Pulls colours, type scale, spacing, radii and shadows from computed styles. Exports CSS variables, SCSS, W3C design-token JSON or a Tailwind theme. |
| Prototype | Tries a design change on the live page without editing the site. Change colours, type, spacing and layout with a visual dashboard whose controls fit the element's layout and the site's theme, or write CSS (and, if you allow it, JavaScript) in a code editor. Keep several variants and switch back to the original to compare. Copy or download the CSS, copy a console snippet, save a userscript or save the variant to the Workspace. The change exists only in your open tab and is gone on reload or Reset page. |

### Network

| Panel | What it does |
| --- | --- |
| Network | Live capture of `fetch`, XHR, WebSocket, EventSource and `sendBeacon`, with a waterfall, timing phases, GraphQL operation names, edit and replay, copy as cURL, fetch or PowerShell, and HAR export. Filters work like DevTools (`status:4xx`, `method:post`, `-exclude`) and add a few for security: `is:insecure`, `is:sensitive`, `is:open-cors`. The Security tab uses what was captured. OpenAPI + types guesses a schema from the JSON the page received ([docs/EXPORTS.md](docs/EXPORTS.md)). "Other sites this page uses" groups the requests by site. |
| Interception rules | Add latency, set request headers, block, mock a response or redirect. Rules are checked in order for each request and are saved between sessions. You can turn on capture from page start for each site. |

### Performance

| Panel | What it does |
| --- | --- |
| Perf | LCP, CLS, INP, FCP and TTFB, each linked to the element that caused it. Slow interactions are split into input delay, processing and presentation. Also shows navigation timing, Long Animation Frame script attribution and a frame-rate profiler. |
| Mutations | A timeline of DOM changes with old and new values. Shows the most-changed elements and the change rate, detects writes that change nothing, can flash changes on the page, and exports to JSON. |
| Audit | Accessibility, performance, script and responsive checks, and unused CSS (a guess: rules that match nothing on the page now), run only when you ask. |
| Security | A security check in three levels for sites you own, have permission to test, or run locally: passive reading, low-impact checks, and an opt-in advanced level. Findings have a severity, a confidence level and a status (Confirmed, Potential, Needs manual verification), with evidence, impact, safe verification steps and fixes. Includes potential attack paths, a remediation plan, scan coverage and Markdown/JSON reports. See [Security checker](#security-checker). The Export section downloads the findings as a SARIF 2.1.0 file (no details or evidence, and no query strings), and the coverage view groups them by OWASP ASVS 4.0.3 chapter (chapter level only). |

### Application

| Panel | What it does |
| --- | --- |
| Storage | View, edit, add and delete localStorage, sessionStorage and cookies that scripts can read. Browses IndexedDB stores (edit and delete records, export a store as JSON), browses Cache Storage (delete entries, export a cache as a ZIP) and unregisters service workers. Every delete asks first. Shows quota usage. |
| Data | Pulls links, images, tables, forms and headings from the page into CSV, JSON, Markdown or HTML. |

### Build and ship

| Panel | What it does |
| --- | --- |
| Export | Saves the selected part of a page as a ZIP: its HTML, the CSS that applies, the JavaScript that refers to it, images, fonts, a preview picture and a README. It can also write the part as a React, Vue or Web Component (built from computed styles, not the site's source), save page bundles, screenshots and a developer report, and compare two exports. Files are checked for credential-like values before saving. A ZIP can be sealed with a passphrase and opened offline with [tools/decrypt.html](tools/decrypt.html). Details: [docs/EXPORTS.md](docs/EXPORTS.md). |
| Sources | Lists the files the page in front is made of, as a tree by frame, site and folder: the page, scripts, styles, pictures, fonts, WebAssembly, the manifest, service workers, frames and inline code, each with its type, size and status. Filter by name or type. A click on a file opens its code, read-only, with line numbers, wrapping and colours for JavaScript, CSS, HTML and JSON; Ctrl+A and Ctrl+C copy all of it. Pretty print puts minified code on lines of its own, and one click brings the file back as the server sent it. Search looks for a text or a regular expression in all files at once, with match case and whole word, and lists the results by file and line; a click opens the file at that place. Original files are searched too once they were read. The results can be saved as Markdown or JSON, after the Secrets check. For the element selected in Inspect it lists where each of its classes is used as a selector in the CSS files, style blocks and original CSS, SCSS and Less files, with the line and a short piece of the rule. Keep a load of the page as A, load the page again, and Compare with A lists which files were changed, added, removed or stayed the same; a file with a new hash in its name is paired with the old one when only one fits. Show changes in a changed file lists its changed lines, with minified code pretty-printed first; they can be copied or saved as a .diff file after the Secrets check. A stays in the panel's memory, at most 50 MB, until its tab or the panel is closed. An open file has its own Find in this file, and notes that say where something looks like a secret (the kind and the line, never the value; a click marks the place in the code), whether the file has a source map that could be read, and which packages the page holds in more than one copy, told apart as the same version twice or two versions. Under Original sources (maps), one click looks for source maps, inside the files or at an address, and lists the original files they hold in their folders. They stay listed when you switch to another browser tab and come back. Save one file as served or pretty-printed, copy it or its address, or save a folder, what the filter leaves, or everything, as a ZIP or as one item in the Workspace (code and text only, at most 10 MB). Nothing is downloaded until you open or save a file, search in files, look for classes, look for source maps, or keep a load to compare with. |
| Site | Detects the site's technology and downloads the files the page uses as an organised ZIP (rendered and original HTML, scripts, styles, fonts, images, manifest and service worker, structured data, a report and a README). Recovers original sources where the site publishes source maps. Never fetches private or loopback addresses. The Site tab also analyses a downloaded site ZIP: which original files make up each script, with their estimated sizes, and which packages appear in more than one folder. "Mirror this site" copies up to 50 pages of the same site, one a second and respecting robots.txt, into a ZIP whose pages link to each other. |
| Recreate | Rebuilds an element from its computed styles, then refines the copy until its layout matches the original. |
| Builder | Adds ready-made sections (navbar, hero, pricing, footer and more) to the open page in the site's own font and colours. They can be moved, copied, hidden, restyled and edited, with undo, and downloaded as HTML and CSS, React, Vue or a Web Component. They stay in your open tab only. |
| Compare | Takes two snapshots of a page, the same page before and after a change or two addresses, and lists what changed: page details, text, headings, links, images, the styles of the main elements, tokens, load times and the screenshot. "Open and take B" opens a second address in the same tab and takes B when it has loaded. A snapshot can be saved to a file and loaded on another day. Saves the result as Markdown or JSON ([docs/EXPORTS.md](docs/EXPORTS.md#page-compare-report)). |
| Playground | An HTML/CSS/JS scratchpad that runs in a sandboxed page with no access to extension APIs. |
| Automate | Records and replays step-by-step workflows, stored as JSON. Saves them as Playwright or Cypress tests. |
| AI | **Ask on this device** answers a question about the selected element with what DevForge measured and, where Chrome's model is ready, with Chrome's built-in AI; every claim is checked against the measurements. Two ready-made questions cover the whole page: **What performance issues exist on this page?** (Chrome's AI answers it too) and **What are the slowest network requests?** It also builds a prompt from the selected element or task. You use it in the AI chat you already use. No API keys are needed, and DevForge sends nothing. **Copy only** stays on your computer. **Copy & open** also opens the AI site's start page; the site gets the prompt only when you paste it there and send it. The prompt is checked for credential-like values before it is copied. |
| Workspace | Projects that collect what you save from other panels (elements, components, screenshots, data, network captures, workflows, playgrounds, prototype variants, page recreations, Builder sections, AI tasks, Security reports, sets of files from Sources), stored in IndexedDB. A set of files opens there with its list and its code, and can be saved as a ZIP again. An item can be 25 MB at most. Larger ones that an older version saved are not listed: a line says how many there are, and they can be downloaded or deleted. |

A command palette (`Ctrl+K`) that also finds and jumps to parts of the tabs, in-panel shortcuts you
can rebind, light, dark and system themes, and a Comfortable or Compact density work in every panel. The panel opens at Home, or at the
last tab if you choose that in Settings → Appearance.

Below about 640 px only the selected tab shows its name. Panels that still do not fit go into the
overflow menu; its button shows how many. The menu lists them under the groups above, with any
shortcut you bound, and works from the keyboard: arrow keys, Home/End or a first letter to move,
Enter to open, Esc to close.

## Security checker

The Security tab is for defensive review of sites you own, sites you have permission to test, and
local or training environments. It reports what it could observe, how sure it is, and what it could
not check. It does not attack anything.

**Scan levels**

| Level | What it does | Request budget |
| --- | --- | --- |
| Passive | Reads the open page (forms, scripts, frames, links, cookies and storage key *names*, mixed content) and its response headers, plus `security.txt`. Includes requests captured in the Network tab. | 3 |
| Standard | Adds low-impact checks: how the site answers a path that cannot exist, `robots.txt`, a short list of well-known sensitive files and admin paths, the page's own scripts (scanned for credential-like values, library versions and source maps). | 60, 250 ms apart |
| Advanced | A longer path list (backups, configuration and debug files, directory listings) and more scripts. Needs a second, explicit confirmation on public sites. | 150, 150 ms apart |

Local and private addresses (`localhost`, `192.168.x.x`, `*.test`, ...) can be scanned directly.
Any other site needs a confirmation that you own it or have permission; the confirmation lasts for
the browser session. You can lower the request limit and raise the pause, but never exceed 200
requests or go below 100 ms.

**What is enforced in code** (`agent/security.js`, not just in the interface)

- Every request goes through one gate: same origin as the page only, `GET`/`HEAD` only, no cookies,
  no custom headers, no request bodies, no credentials in addresses.
- Probe paths are plain absolute paths (no query, no `..`, no `//`). Redirects are not followed, so
  a redirect off the site is reported and never contacted.
- A request budget, a minimum pause, a timeout, a cap on bytes read, and cancellation.
- The scan stops if you switch tabs or navigate, and every request is listed in the report with
  its purpose.

**What it checks**

- Transport and headers: HTTPS, mixed content, CSP quality, HSTS, framing, nosniff, referrer and
  permissions policy, CORS, version disclosure, cache headers on sign-in pages.
- Cookies: names and flags. Without the optional `cookies` permission only script-readable cookies
  are visible, so HttpOnly cannot be judged; with it, HttpOnly, Secure, SameSite, lifetime and
  Domain scope are exact. Values are never read.
- Client-side exposure: credential-like values in scripts (AWS, Stripe, GitHub, Slack, SendGrid,
  private keys, JWTs with their claims checked, generic assignments), exposed source maps, token-like
  web-storage keys, HTML comments, generator banners, error output and debug pages.
- Code patterns that may indicate XSS: risky DOM functions, URL parameters echoed in scripts or
  attributes, inline handlers, `javascript:` URLs, third-party scripts without Subresource Integrity,
  unsandboxed frames, scripts from `polyfill.io`, and library versions with known advisories
  (offline list, versions read from file names).
- Exposure: `.git`, `.env` and variants, `.svn`, `.htaccess`, backups and database dumps, log and
  configuration files, directory listings, phpinfo, Spring Actuator, Werkzeug and Laravel debug
  tools, API documentation, admin interfaces. A hit needs a content signature, not just HTTP 200, so
  single-page apps that answer every path with 200 are not flagged.
- Check again: after you fix the site, a finding about an exposed path or the response headers can be
  run again on its own, under the same limits as a scan. It answers fixed, still present or could not
  check, and leaves the saved report as it was.
- Hardening helpers, separate from the scan: a `Content-Security-Policy-Report-Only` suggestion built
  from what the page loads, and Subresource Integrity tags for its third-party scripts and styles.
  The integrity hashes need each file downloaded twice, within the usual limits.
- Indicators that need a person: open-redirect style parameters, sequential IDs (possible IDOR),
  POST forms without a CSRF token field, upload forms, CORS behaviour that cannot be tested from an
  extension. These are labelled **Needs manual verification** with safe steps.

**How findings are reported**

- *Severity* (how bad if real) and *confidence* (how sure the evidence is) are separate. Status is
  **Confirmed** (the condition itself was observed; this does not mean it is exploitable),
  **Potential**, **Needs manual verification** or **Informational**.
- Secret values are never kept: findings show a type, a masked prefix and a length. Cookie, storage
  and URL-parameter values are not read into reports. Every string in a report also passes a last
  scrubbing step for credential-shaped values.
- Credential-like values are never tried against any service.
- Potential **attack paths** combine findings (for example no CSP + risky DOM code + a script-readable
  session cookie). Each lists the steps, the conditions that must still be verified, and how to break
  the path, and is always labelled potential.
- A remediation plan groups fixes by priority and effort, with copy-paste examples.
- The coverage tab lists every check as done, partial, skipped or failed (with the reason) and what
  a browser extension cannot test: TLS configuration, injection and XSS execution, access control,
  authentication strength, CORS reflection, rate limiting, other subdomains and DNS. There is no
  overall score.
- Reports export as Markdown or JSON, save to Workspace (and reopen from there), and a disclosure
  message template can be edited before you send it.

**Limits that come from the browser**: `Set-Cookie` headers and HttpOnly cookies are hidden from
extensions, TLS details are not available, and server-side flaws need controlled testing that
DevForge does not do. Library versions come from file names and can be wrong.

### Owner mode

An optional **Owner** tab (under Security) lets you protect the detailed technical record of a scan
with a passphrase you choose: scan configuration, timings, response header values, probe results,
the request log and extension state are encrypted (AES-GCM, PBKDF2-SHA256) in this browser and can be
opened or exported (redacted by default) only after unlocking. Unlocked, it can also encrypt your Workspace items,
remember sites you have authorised (so the per-site ownership tick is pre-filled until it locks), and lets you pick the
idle-lock time. It never raises a scan limit, never widens a scan beyond the tab's site, never skips the Advanced
confirmation, and does not prove your identity to anyone. Read
[docs/OWNER-MODE.md](docs/OWNER-MODE.md) for the trust boundary before relying on it.

## Architecture

```
background.js        Service worker. Opens the panel and passes keyboard and context-menu
                     commands to it. No other work happens here.
sidepanel.html       The workbench UI. Classic scripts that share one scope, in load order:
  lib/               Pure helpers (HAR, ZIP, token maths, redaction, validation, storage, guarded
                     fetching in net.js, and the security checker: secprobe.js detectors and
                     probe catalog, secscan.js analyzers, secreport.js attack paths, plan,
                     coverage and exports).
                     Each also exports itself through module.exports so it can be tested in Node.
  panel/core.js      Shared state, DOM helper, agent injection and messaging.
  panel/icons.js     Icon set used by the tab bar, Home and Security.
  panel/owner.js     Owner mode: passphrase session, sealed technical diagnostics (see
                     docs/OWNER-MODE.md; lib/owner.js holds the crypto).
  panel/*.js         One file per panel, registered with registerTab(). The Security tab is
                     split into securityrun.js (scan runner) and security.js (interface).
  panel/boot.js      Tab bar, command palette, theming and startup. Loaded last.
agent.js, agent/*    The page agent (agent/security.js reads the page for the Security panel and
                     owns the scoped request gate). Injected on demand into the page's isolated
                     world, never at page load. It is versioned (AGENT_VERSION) so an outdated copy left in a tab
                     is replaced. Each value it returns says where it came from: observed,
                     extracted, inferred, generated or unavailable.
netbridge.js         Isolated-world half of the capture handshake (holds the entry secret).
netcap.js            Network capture and interception. Runs in the page's MAIN world so it can
                     wrap fetch / XHR / WebSocket / EventSource / sendBeacon. Can be registered
                     at document_start for each site.
sandbox.html/.js     Runs Playground code on an opaque origin with its own strict CSP.
```

Where data is stored: settings and interception rules go in `chrome.storage.local`, a command
waiting for the panel to start and the Security tab's per-site confirmations go in
`chrome.storage.session` (cleared when the browser closes), and Workspace projects, including saved
security reports, go in IndexedDB. None of it leaves the browser. Everything is checked when it is read back
(`lib/stored.js`): a damaged value is replaced by its default or left out, and Settings lists what was
ignored. Workspace data is stored in plain form unless you turn on encryption in Owner mode, so treat
saved security reports (which describe a site's weaknesses) like any other sensitive file.

Network capture isolation: the capture log lives in a closure inside the page's own JavaScript
world (the only place `fetch` and XHR can be wrapped), but it is not exposed as a global. A random,
non-enumerable entry function guarded by a 256-bit secret is handed to the isolated-world
`netbridge.js` and then to the panel at page start, so page scripts cannot read the log or change
its rules. Code that runs in the page before DevForge can still tamper with built-ins; see
[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `scripting` | Puts DevForge's page agent and network recorder into the page you work on, only when a tool needs them. |
| `sidePanel` | Shows DevForge in the browser's side panel. |
| `storage` | Keeps your settings, interception rules, performance history and scan records on this computer. |
| `contextMenus` | Adds "Inspect with DevForge" to the right-click menu. |
| `clipboardWrite` | Copies code, selectors and prompts when you click a Copy button. Chrome lists it as "Modify data you copy and paste"; DevForge only writes to the clipboard and never reads it. |
| `declarativeNetRequest` | Blocks DevForge's own downloads from reaching private, loopback or link-local addresses, at every redirect step. It only blocks. It cannot read or change pages. Chrome lists it as "Block content on any page"; DevForge's rule blocks only its own requests. |
| Site access (all sites) | Lets DevForge work on the page in front without asking for each site. Settings → Site access can limit DevForge to sites you list. Chrome's own Site access setting for the extension still applies. |
| `cookies` (optional) | Asked for only from the Security tab, for one site, to read whether cookies are HttpOnly, Secure and SameSite. Cookie values are never read into reports. |

`debugger` is not requested. `activeTab` is not requested either.

The code holds one web address that DevForge never loads: `cdn.tailwindcss.com` in `lib/gen.js`. It is
written into the `index.html` of a Tailwind export, so that exported page can load Tailwind.

## Development

The extension has no build step and no runtime dependencies: the files in the repository are exactly
what Chrome loads. Node 18 or newer runs the checks and unit tests.

```sh
npm run verify       # syntax, manifest and file-reference checks, then the unit tests (no install needed)
npm run lint         # ESLint (needs `npm ci`; Node 20.19+ or 22.13+)
npm run verify:all   # lint, then verify
npm run e2e          # drives the real extension in Chromium against local training sites
npm run e2e:features # panel features: security trend, compare, bundles, prototype, Owner mode
npm run e2e:exports  # element, page and site exports against a local demo site
npm run a11y         # axe-core over every panel, both themes, 1280 px and 360 px
npm run e2e:layout   # every panel from 247 px to 1280 px: nothing cut off, overlapping or split
```

The browser suites need Playwright and a Chromium build (set `PLAYWRIGHT_MODULE` and `CHROME_PATH`
if they are not found). They start local servers (`e2e/fixtures.js`: a weak test site, a clean
single-page app that answers every path with 200, a "private" target that redirects must never reach,
and a demo page for exports), load a scratch copy of the extension with host access granted, and check
behaviour on the wire. `node e2e/run.js --shots <dir>` also saves screenshots.

Unit tests are in `test/` and cover the pure modules in `lib/`. See [CONTRIBUTING.md](CONTRIBUTING.md)
for conventions and [docs/](docs/) for the security model, Owner mode, exports, accessibility and
browser support.

`npm run package` makes the release files in `release-out/`: `DevForge-<version>-extension.zip`, with
only the files Chrome loads (the list is `EXTENSION` in `scripts/package.js`), `DevForge-<version>-source.zip`,
and a `.sha256` file for each. Files are stored in sorted order with a fixed timestamp, so two runs give
the same checksum. `npm run check` fails if the version differs between `manifest.json`, `package.json`,
`package-lock.json` and the newest `CHANGELOG.md` heading. Keep the manifest `description` at 132
characters or fewer.

`tools/livecheck/` checks a release ZIP before it goes to the Chrome Web Store: the package, the
permissions against their written reasons, and a run through every panel in Chromium with a report. It has
its own `package.json`; see [tools/livecheck/README.md](tools/livecheck/README.md).

`tools/ai-eval/` is the release gate for DevForge's AI features: 60 questions with known answers, a
check that blocks wrong or page-steered answers, and ten stages a release must pass. CI runs it with a
fake engine on pushes to main and next and on pull requests; see
[tools/ai-eval/README.md](tools/ai-eval/README.md).

What DevForge keeps and sends is described in [PRIVACY.md](PRIVACY.md).

## License

Released under the [MIT License](LICENSE).

Bundled third-party code, both MIT-licensed by their own authors:
[Acorn](https://github.com/acornjs/acorn) 8.18.0 (`lib/acorn.js`) and
[js-beautify](https://github.com/beautifier/js-beautify) 1.15.3 or 1.15.4 (`lib/beautifier.min.js`).

Both files are copies of the published npm packages (`dist/acorn.js` and `js/lib/beautifier.min.js`),
byte for byte, and `npm run check` fails if either one changes. js-beautify 1.15.3 and 1.15.4 ship the
same file, so the exact release cannot be told apart. When this was checked (2026-12-17) the newest
releases were Acorn 8.19.2 and js-beautify 2.0.3. DevForge has not moved to them yet. To update one,
replace the file with the new release, compare it with the package, then change the SHA-256 in
`scripts/check.js` and the version here.

The panel font is [Source Serif 4](https://github.com/adobe-fonts/source-serif) 4.004 by Adobe, under the
SIL Open Font License 1.1 (`fonts/OFL.txt`). The two `.woff2` files are the latin and latin-ext
subsets from the `@fontsource-variable/source-serif-4` 5.3.1 npm package, unchanged, and `npm run check`
fails if either one changes.
