# Exports

DevForge has three ways to take code out of a page. Pick by how much of the page you need.

| You want | Use | Result |
| --- | --- | --- |
| One part of a page: a card, a form, a header | Export → Selected part | A ZIP, or a single file |
| The files a page loads, as a browsable copy | Site → Download all site code | A ZIP with a rewritten copy of the page |
| A hand-picked mix (scripts, stylesheets, storage, network, HAR) | Export → Page bundle | One ZIP, or separate files |

Nothing is uploaded anywhere. Downloads of images, fonts and scripts come from the site that serves
them and follow the private-address rules in [SECURITY-MODEL.md](SECURITY-MODEL.md).

## Selected part

Pick an element (Inspect → pick, or the shortcut `Ctrl+Shift+U`), then open Export. The ZIP is laid
out like this:

```text
part-<name>/
  README.md                  what the part is, what it contains, how to use the files
  preview.png                a picture of the part as drawn when it was exported
  html/outer.html            the element and everything inside it (scripts removed)
  html/inner.html            only what is inside the element
  html/in-context.html       the part wrapped in the opening tags of its ancestors
  html/with-shadow-dom.html  the part with open shadow roots written out (only if it has any)
  html/standalone.html       opens in a browser with the styles applied; no scripts run
  html/svg/01.svg …          each inline SVG as its own file
  css/styles.css             the rules that apply to the part, with their media queries,
                             animations, fonts and the custom properties they read
  css/computed.css           the final value of every property of the outer element that
                             differs from the browser default
  css/matched-rules.json     every rule matching the outer element: stylesheet, specificity, winner
  css/inherited.json         which ancestor sets each inherited text property (font, colour …)
  css/shadow-dom.css         styles that live inside open shadow roots (only if there are any)
  js/handlers.js             inline event handler attributes (onclick, …)
  js/inline-scripts.js       code from inline scripts that refers to the part
  js/external-fragments.js   pieces of the page's script files that refer to the part
  data/selectors.txt         CSS selectors, XPath and a JS path that find the part again
  data/accessibility.json    role, accessible name and related facts
  data/structure.json        element tree, headings, forms, links, images, attributes
  data/text.txt              the visible text
  data/pseudo-elements.json  ::before / ::after content, which is not in the HTML
  data/framework-attributes.json  attributes added by frameworks (scoped-style ids and similar)
  data/json-ld.json          structured data inside the part (only if there is any)
  data/media-rules.json      media queries in the part's CSS, their breakpoints, and which apply at each preview width
  preview-responsive/        the part at 360, 768 and 1280 px (only with "capture 3 widths")
  data/assets.json           every image, font and media address, and the download result
  data/meta.json             page address, selector, framework hints, provenance
  assets/                    downloaded images, fonts and media
```

Files marked "only if" are written only when the part has that kind of content. Two options change
the output: **format code** (readable indentation, on by default; off keeps the text exactly as
the browser serialised it) and **include a preview picture** (uses the visible-tab capture, so the
part is scrolled into view and the tab must stay visible for a moment).

An export downloads at most 80 images, fonts and media files. Fonts the page uses and the picture each
image shows come first; the other sizes an image offers (`srcset`) and font weights the page never loaded
fill the rest. Of each `@font-face`, only the first format Chrome can use (usually woff2) is downloaded;
`css/styles.css` still lists the others. Every file that was left out is listed in `data/assets.json` and
the README with the reason.

The buttons beside the ZIP download one file each: Outer HTML, Inner HTML, CSS, JavaScript (handlers,
inline scripts and script-file fragments joined), Documentation (the README) and Metadata.

How script code is matched to the part: script text is parsed, and a statement is included when a
string in it contains the part's `#id`, a `.class`, or a `[data-attribute]`, or when it declares a
function that the part's inline handlers call. A whole function is returned when it is short enough.
This is name matching, not execution tracing, so treat it as a starting point and check it before
you reuse it. Listeners added with `addEventListener` cannot be listed by an extension; they appear
only when the script that adds them is found.

If the selection covers (nearly) the whole page, the export becomes a
page export: rendered HTML, every inline and external script, every stylesheet, source maps, the web
app manifest and service worker scripts, a `_manifest.json` that lists what could not be read and why,
and a README for the page.

## What it finds, compared with Chrome DevTools

| DevTools can | DevForge's Selected part export | Notes |
| --- | --- | --- |
| Copy outerHTML / innerHTML | `html/outer.html`, `html/inner.html` | Formatted by default. The DOM as rendered now, not the original template. |
| Show the element inside its parents | `html/in-context.html` | Ancestors' opening tags, not their other children. |
| Show shadow DOM | `html/with-shadow-dom.html`, `css/shadow-dom.css` | Open roots only. Closed roots are invisible to extensions. |
| Matched rules, computed values | `css/matched-rules.json`, `css/computed.css`, `css/styles.css` | Rules from stylesheets the browser lets the extension read. |
| Inherited styles | `css/inherited.json` | The ancestor that sets each inherited property. |
| ::before / ::after | `data/pseudo-elements.json`, assets used by generated content | |
| Copy selector / XPath / JS path | `data/selectors.txt` | |
| Capture node screenshot | `preview.png` | |
| Sources panel, source maps | `js/*` fragments; the Sources tab saves files and folders; the Site export recovers source-map sources | Fragments are found by name matching. |
| Event listeners panel | not available | Listeners added with `addEventListener` can be read only through the debugger, which DevForge does not request. |
| Coverage, request initiators | not available | Same reason. Network capture covers fetch/XHR made by scripts. |

To get three widths, tick **capture 3 widths** before you export. DevForge resizes this browser window to
360, 768 and 1280 pixels, takes a picture of the part at each one, and puts the window back to its
old size, even when a picture fails. Each picture is in `preview-responsive/`. A maximised window is
made normal for the pictures and maximised again afterwards. A full-screen or minimised window is
skipped, and the README says so. The resize is short, but the window does change for a few seconds.

`data/media-rules.json` lists the media queries in the part's stylesheet. It says which breakpoints
each query uses and whether it applies at each of the three widths. Only `min-width` and `max-width`
(in px or em) are judged. A query with another feature, such as `prefers-color-scheme`, is marked
`unknown` and not guessed.

## Component code

Under the same **Selected part** section, pick a **component type** and click **Generate component
(ZIP)**. The code is built from the part's computed styles, the same way the Recreate tab builds it,
so it looks like the part but is not the original source.

| Type | Files |
| --- | --- |
| React component (JSX and CSS) | `Name.jsx`, `Name.css` |
| Vue single-file component | `Name.vue` |
| Web Component (shadow DOM) | `element-name.js`. The file defines a custom element and puts the styles inside its shadow root. |
| React project (runs with Vite) | `package.json`, `index.html`, `vite.config.js`, `src/main.jsx`, `src/Name.jsx`, `src/Name.css` |

Every ZIP has a README that says where the code came from (the element's selector and the page
address) and how to run it. The code files start with a comment that says the same.

Limits: event handlers, page scripts and state are not copied. Compare the result with the original
before you use it. A custom element name needs a hyphen, so a name without one gets `-part` added.
The React project pins React 18.3 and Vite 5.4. Run `npm install` once before you use it.

## Compare two exports

In the Export tab, under **Compare two exports**, pick two ZIP files made by Export or Site and click
**Compare**. The report lists the files that were added, removed or changed, and it can be saved as
Markdown or JSON. Nothing is uploaded; both ZIPs are read in the panel.

How each kind of file is compared:

- HTML ignores whitespace, comments and the ids DevForge writes (`df-…`, `__df_…`). It reports
  the elements and the text that were added or removed.
- CSS is compared rule by rule, by selector. A rule with the same selector and a different body
  is reported as changed. A media block is one rule.
- JSON ignores the fields that hold a time (`created`, `generatedAt` and similar).
- Everything else is compared by its SHA-256.
- `README.md`, `_manifest.json`, `_devforge/report.json` and `RECREATION-REPORT.md` are left out,
  because they hold the time of the export. The report says which files were left out.

The top folder with the export's name is ignored, so two exports of the same part can be compared.
A ZIP with a name that tries to leave its folder (`../`, an absolute path, `C:/`) is skipped and
listed. A file over 2 MB is compared by its bytes. A comparison of more than 5,000 files is refused.

## Site → Download all site code

Scan the page first, then download. The ZIP contains:

```text
README.md                    counts, layout and the files that failed
index.html                   the rendered page, links to downloaded files pointed at the local copies
_original/page.html          the HTML exactly as the server sent it
site/<host>/…                every downloaded file, laid out like its address
inline/                      each inline <script> and <style> as a file
app/                         web app manifest and service worker scripts
data/page.json               title, meta tags, headings, forms, links, microdata
data/json-ld.json            structured data
docs/OVERVIEW.md             a plain description of the page
_sourcemaps/                 original sources recovered from source maps with embedded content
_captured-api/               responses seen while Network capture was on, secrets masked
_devforge/report.json        every file: saved, failed or skipped, and why
```

A file is saved with the ending its type calls for (a stylesheet from `/w/load.php?…` becomes
`load.php~….css`), and small SVG images (up to 64 KB) and fonts (up to 512 KB) that a stylesheet or a
`<style>` names are written into it as `data:` addresses, so `index.html` opened from disk keeps its styles
and icons. An address a stylesheet names without a known file ending counts as an image.

Limits: at most 1,500 files, 150 MB in total, 25 MB per file. Private and loopback addresses that the
page is not on are never fetched. API addresses are not requested again; responses captured in the
Network tab are included instead.

## Sources → Save as ZIP

**Save all as ZIP** saves every file in the list, or what the filter leaves of it. Click a folder first to
save only that one: its ZIP starts with the folder itself. The ZIP of everything contains:

```text
README.md                    the page, the time, and every file that could not be read, with the reason
site/<host>/…                the files as the server sent them, laid out like their addresses
inline/                      code written inside the page; frame-1/, frame-2/ … for its frames
original-sources/<script>/   original files from source maps, when they were read before
```

- The limits and the rule for private addresses are those of the Site download. Files of other sites are
  read without your cookies, and so are files over 8 MB; the README names those of the page's own site.
- The Secrets check reads every file before the ZIP is made. For a very big ZIP (139 MB in our test) the panel does
  not answer for two to three seconds, longer on a slow computer. The Site download does the same.
- Reading stops, and nothing is saved, when you click **Stop** or another page comes to the front.
- **Save as served** in an open file gives its exact bytes. **Save pretty-printed** gives the same code with
  line breaks and spaces, under a name that ends in `.pretty.js`, `.pretty.css` and so on.

## Sources → Save to Workspace

With **Save to** set to Workspace, the same two buttons keep the files as one item there instead of a ZIP. Only
code and text are in it, 10 MB at most. Over that nothing is saved, and the tab says so. Pictures, fonts, sound and
other files that are not text are left out and counted.

**Open** in the Workspace lists the files and shows the code of each. **Save as ZIP** there gives the ZIP that
Sources would have made without the other files, byte for byte as the server sent them, also in encodings
other than UTF-8. Nothing is fetched again for it.

- Inside the Workspace the files are as they came, with any secret in them. The Secrets check runs when they
  leave it: in **Save as ZIP**, in **Copy file** and in Export.
- With Workspace encryption on, the set is encrypted, and nothing is saved while Owner mode is locked.

## Workspace → Hidden items

An item over 25 MB that an older version saved is not listed. A line in the Workspace says how many there are in
this project, or in all projects during a search. **Download** saves one file for each of them: a screenshot as
the picture, anything else as JSON with all that was saved (title, address, date and content). Nothing of them is
shown in the panel, and as with **Download** on a listed item there is no Secrets check. An encrypted item is
decrypted for its file. While Owner mode is locked nothing is saved. **Delete** asks first.

## Sources → Search results

**Save as Markdown** and **Save as JSON**, above the results of a search, save what is listed: the page, the
time, what was searched for and how, how much was found, what was not searched and why, and for each file its
address and its results, each with its line and the piece of code round it. The buttons wait while a search
runs. Of more than 5,000 results the first 5,000 are in the file, and it says how many more there are.

The Secrets check works on the whole text of each file while it is searched, not on the short pieces: a key
that is cut off in a piece, or has lost the `password = ` in front of it, is still found and masked. When what
you searched for is most of a key itself, a masked file does not repeat it.

The JSON has `kind: "devforge-search-results"`, `page`, `savedAt`, `search` (`text`, `regex`, `matchCase`,
`wholeWord`), `results`, `listed`, `filesSearched`, `filesInAll`, `notes`, `files` (each with `name`, `from`,
`results` and `listed`: `line`, `before`, `match`, `after`) and, when something was found, `secretsCheck`.

## Sources → Save changes

**Show changes**, in a file that Compare with A lists as changed, puts its changed lines in place of the code.
**Save changes** saves them as `<file>.diff`, a unified diff that editors and `patch` read. Above it are the address,
when A was kept, when the other file was read and, for minified code, that both were pretty-printed first. Such a diff fits the
pretty-printed files, not the files as they came.

The Secrets check works on the whole text of both files, not only on the changed lines: one line out of the
middle of a private key is still masked. **Copy changes** goes through the same check.

- Files with more than 200,000 lines are not compared line by line. Line ends (Windows or Unix) do not count as
  a change, and are not in the file.

## Site → Mirror this site

Copies pages of the site in the open tab into one ZIP. Tick "I own this site, or I have permission to copy
it." first; the button stays off until then. The ZIP contains:

```text
index.html                   the list of copied pages, each linking to its copy
README.md                    what was copied, how, and what was left out
site/<host>/…                the pages and the files they use, laid out like their addresses
_devforge/report.json        every page and file: saved, failed or skipped, and why
```

- It starts at the page in the tab and follows links to pages with the same scheme, host and port. Links
  to files (PDFs, images, archives) are not followed as pages. A page address without an ending is saved
  with `.html` (`/about` becomes `about.html`, `/docs/` becomes `docs/index.html`).
- A file whose ending does not match the type the server gave gets the right ending, because a browser
  opening the copy from disk goes by the ending: a stylesheet from `/w/load.php?…` is saved as
  `load.php~….css`.
- Small SVG images (up to 64 KB) and fonts (up to 512 KB) that a stylesheet or a `<style>` names are also written into
  the stylesheet as `data:` addresses. Chrome refuses a mask image or a web font from another file when
  a page is opened from disk, so icons drawn as masks and web fonts would otherwise be missing.
- robots.txt is read first. Pages it keeps out are not requested. The pause between two page requests is
  one second, or the site's `Crawl-delay` when that is longer (at most ten seconds).
- Pages are copied as the server sends them. Links between copied pages, and to copied styles, scripts,
  images and fonts, point at the copies; other links get their full live address. A script that was not
  copied keeps the address it had.
- "Let each page's scripts run first" is for sites that build their pages in the browser, where the
  server sends little more than an empty shell. Each page is then also opened in a background tab next to
  yours. Once its content has stopped changing (at most 8 seconds), the page is copied as it looks, with
  its scripts taken out, so the copy does not change or call the site when opened. Each page is requested
  twice this way: once for the server checks and once by the tab. If a page cannot be loaded in the tab,
  or it moves to another site, it is copied as the server sent it and the report says why. The
  background tab is closed at the end; closing it yourself stops the mirror.
- Limits: 50 pages (20 unless you change it), 5 MB per page, 25 MB per file, 1,500 files, 150 MB and 15
  minutes in all. Cancel, or a limit, stops it and saves what it has, marked as partial in the README.
- Requests go through the open tab, so a site you are logged in to gives the pages as you see them. If
  the tab moves to another site, the mirror stops.
- Files from other sites (a CDN, for example) are not copied; the pages keep their live addresses.

## Bundle analysis

Under **Bundle analysis** in the Site tab, pick a ZIP from **Download all site code** and click
**Analyse**. For each script that has a source map, the script's bytes are split between the
original files the map names. The table lists the largest files, and a second table lists packages
that appear in more than one folder (two copies of `lodash`, for example). Nothing is uploaded.

What the numbers mean:

- A map is found through the `sourceMappingURL` comment at the end of a script, through a `.map` file
  with the script's name, or as an inline map. A map at an `https:` address is not followed.
- Sizes are estimates from the mapping. A byte that the map does not cover is counted as unmapped.
- Indexed maps (with `sections`) are not analysed. The report says so.
- If no map in the ZIP has its source text (`sourcesContent`), the report says that. The file names
  and sizes still come from the map.

Save JSON writes the same figures for another tool. The source text is never shown in this report.

## OpenAPI and types from captured calls

In the Network tab, **OpenAPI + types** writes a ZIP from the calls in the current filter:

```text
api-<time>/
  openapi.json   OpenAPI 3.0.3, one operation per method and path
  types.d.ts     TypeScript types for each request and response body
  README.md      what was used and what was left out
```

The schemas are guesses from the JSON that was captured. They are not the real API.

- Paths with numbers or UUIDs in them are grouped: `/users/42` and `/users/7` become `/users/{id}`.
- A key is required only when every sample had it. A value that is sometimes null is nullable.
  A value of more than one type becomes a union.
- Query keys are listed as parameters. Their values are not written.
- Only the origin with the most calls is used. Calls to other origins are counted in the README.
- Bodies that are not JSON, or are cut short, are skipped and counted.
- The output holds types only, never the values in the bodies, so a token in a body is not copied.
  The export still goes through the secrets check before the download.

## Resources that load after the page

Some scripts, stylesheets and images arrive after the first render. They are not in the HTML that
the browser first loaded, so an export made before they arrive does not have them.

To catch them, press **Start watching for late resources** in the Export tab, or tick
**resources that load after the page** in the Site tab's options, before the page loads them. Two
observers then record what arrives: one for script, stylesheet, image and media elements added to
the page, and one for the browser's resource timing, which keeps entries after the timing buffer is
full.

- Part export: tick **include resources that load after the page**. The files go in
  `loaded-later/` (`js/`, `css/`, `images/`, `other/`), and `data/loaded-later.json` lists each
  resource with its status.
- Site ZIP: the same resources join the download queue, under `site/`, with their own entries
  in the report.

What is not done, and why:

- API and XHR calls are listed, not sent again. Sending a request again can change data on the
  server, so the Site download leaves these out. Network capture keeps their responses.
- Resources loaded before watching started are listed only if the browser still has their
  timing. Nothing before that point is recorded, and the file says so.
- Frames, shadow roots and elements that are added and removed again are not watched.
- Private addresses that the page is not on are skipped, as in every other download.
- Limits: 300 entries, 60 files, 8 MB per file.

## Secrets check

Before a ZIP, a single exported file or an AI prompt leaves the panel, DevForge looks for values that
have the shape of a credential: AWS access keys, Stripe live keys, GitHub, Slack and SendGrid tokens,
Google API keys, private keys, JSON Web Tokens, and assignments such as `apiKey: "…"` or
`"password": "…"` with a long, non-placeholder value. Images, fonts and other binary files are not
read. If anything matches, a dialog lists each match as kind, file and line (the value is never shown)
and asks what to do:

- "Mask them" replaces each value with `[REDACTED:kind]`. A private key is replaced from its first
  line to its last. The rest of the file is unchanged.
- "Keep, with a warning" exports the files as they are.
- "Leave those files out" drops every file that has a match (ZIPs only).
- "Cancel" saves nothing.

Unless you cancel, a ZIP also contains `_devforge-secrets.md`, which lists the same kind, file and
line. The files that describe the export (README, overview, report, manifest) list what is in the ZIP
after the check, and the README and the overview say what it did.

It is a check on shape only. It can flag a public key or an example, and it cannot find a secret
that looks like ordinary text. Review the files yourself before you share them.

## Storage: IndexedDB, Cache Storage and service workers

The Storage tab lists the databases, caches and service workers of the page. Each one has a
**Browse** button.

- IndexedDB: a store shows up to 200 records at a time. A record can be edited when its key is
  kept outside the value. The editor takes JSON. Dates written as `{"$date": "…"}` are saved as dates.
  Other marked values (binary data, blobs, maps) are written as they are shown, so they change. A
  store whose key is inside the value cannot be edited or deleted here. **Export this store** writes
  up to 10,000 records or 20 MB as JSON. The file says whether it is complete.
- Cache Storage: lists up to 500 entries with their status, type and size. **Export cache (ZIP)**
  saves each body under `cache/` with a `manifest.json`. It stops at 50 MB of bodies, and bodies
  over 8 MB are listed but not saved. An opaque response has no body the browser lets scripts read.
  The export goes through the secrets check.
- Service workers: **Unregister** stops the worker for its scope. The page can register it again
  on its next visit.

Every delete asks first. Deleted data cannot be recovered from DevForge. Export first if you need a
copy.

## Encrypted ZIP

Tick **encrypt the full ZIP** in the Export tab and choose what it is sealed with:

- **a passphrase typed here**: type it twice (at least 12 characters).
- **my Owner key**: there is nothing to type. This choice is there only while Owner mode is unlocked, and
  it goes back to a passphrase when Owner mode locks.

Then click **Download everything (ZIP)**. The file is named `<name>.zip.devforge-enc`. It is a JSON file
that holds the ZIP sealed with AES-GCM and a random IV. The header (the key settings, the IV and the time)
is checked with the data, so changing any part of the file makes it fail to open. There is no way to
recover a file whose passphrase you lost.

With a passphrase (version 1 of the format), the key comes from that passphrase with PBKDF2-SHA256, 600,000
rounds and a random salt.

With the Owner key (version 2), the file opens with your Owner passphrase. The key starts from the same
PBKDF2 step that unlocks Owner mode (the salt and rounds of your Owner record, copied into the file). Of the
64 bytes it gives, the second 32 go through HKDF-SHA256 with a new random salt for each file, which gives
the file's key. So the file never holds the Owner check value, and its key is not the one that seals the
scan records. The file holds the Owner salt, which is not secret. If you change the Owner passphrase later,
files made before still open only with the passphrase that was in use when they were made.

To open the file, download DevForge's source code (the repository, or "Source code (zip)" on its Releases
page), unzip it and open `tools/decrypt.html` in a browser. It works without a network connection, and it
does not send the file or the passphrase anywhere. Choose the file, type the passphrase (for a file sealed
with the Owner key, the page asks for the Owner passphrase) and save the ZIP. A wrong passphrase gives one
message and no output.

## Builder sections

Builder → "Download ZIP" saves the sections Builder added to the open page, top first and as they are
now: edited text, style panel values and extra CSS included. Hidden sections and ones that are off the
page are left out, and the README says how many. The ZIP holds:

- `index.html` and `styles.css`: the sections as a plain page.
- `react/`: one component per section, with its CSS file.
- `vue/`: one single-file component per section.
- `web-components/`: one custom element per section, with its CSS inside its shadow root.

Each section gets its own class (`dfb-s1`, `dfb-s2`, ...), so two copies of one section keep their own
colours. A section made with Tailwind classes has no CSS of its own and no web component. "Copy CSS
patch" copies `styles.css`. Both pass through the [secrets check](#secrets-check) first.

"Before and after" scrolls the page to the first section and takes two pictures of what the window
shows: without the sections, then with them. "Download pictures" saves a ZIP with `before.png`,
`after.png` and `before-and-after.png` (the two side by side). Taking the pictures is not a change in
Undo; the sections are out of view for about a second.

## Automate test files

"Playwright test" saves `devforge-workflow.spec.js` and "Cypress test" saves `devforge-workflow.cy.js`.
Each opens the page the workflow was made on and runs its steps in order: click, type (a select box gets
the option), read text or an attribute, wait for an element, wait, and go to an address. When a step has
fallback selectors, the first one that matches is used, as in the runner. Selectors that start with `/`
are XPath. What a step reads is printed at the end of the run.

Selectors, typed text and addresses are written as string literals only. The start address and the
addresses of steps lose any token, key or password in them. Both files pass through the
[secrets check](#secrets-check), so a key typed in a step is caught before the file is saved.

A step marked "continue on error" logs its failure in Playwright and goes on. Cypress cannot catch a
failed command, so there the step only runs when its element is on the page. Cypress needs `cy.origin()`
for steps on another site; the file says so next to such a step.

## Unused CSS list

Audit → "Unused CSS" → "Download the list" saves `unused-css-<site>-<date and time>.txt`: the selectors
of the style rules that matched nothing when the check ran, grouped by stylesheet, at most 300 per
stylesheet. It is a guess. A rule can be for another page, a state the page was not in, or content that
loads later. It passes through the [secrets check](#secrets-check).

## Page Compare report

Compare → "Save Markdown" saves `page-compare-<site>-<date and time>.md` and "Save JSON" saves the same
result as `.json`. Both list what differs between snapshot A and snapshot B:

- the page details: address, title, language, window size and the main meta tags;
- the content: element counts by tag, and the headings, text blocks, links, images, scripts and
  stylesheets that were added or removed (the Markdown shows the first 30 of each list);
- the computed styles of the main elements (landmarks, headings, links, buttons, form fields and elements
  with an id), matched by tag, id and class, property by property;
- tokens: colours, font families, sizes and weights, spacing, corners, shadows and CSS variables;
- load times and sizes, with a change of 10 % or more marked as better or worse (the element count and
  the page height are shown without that mark: a longer page is not worse);
- the share of pixels that changed in the visible area, when both snapshots have a screenshot of the same
  size. The pictures themselves are not saved in the report.

The report quotes page text, so both files pass through the [secrets check](#secrets-check).

## Page snapshot file

Compare → "Save A to a file" (or B) saves one snapshot as `page-snapshot-<site>-<date and time>.json`, to
compare with the same page on another day. "Load A from a file" (or B) reads it back in place of that
snapshot. The file is JSON:

```json
{
  "format": "devforge-page-snapshot",
  "version": 1,
  "snapshot": { "url": "…", "takenAt": "…", "dom": { … }, "styles": [ … ], "tokens": { … }, "perf": { … } },
  "screenshot": "data:image/png;base64,…"
}
```

`screenshot` is there only when the snapshot has one. The snapshot passes through the
[secrets check](#secrets-check) before it is saved. The picture is added after that check and is not
read by it, so leave out the screenshot (untick it before you take the snapshot) when the visible part of
the page shows something private.

A file is checked field by field when it is loaded, the same way as a snapshot kept in the browser. A file
that is not a snapshot, comes from a newer version or is damaged is refused with the reason, and the
snapshot already in the panel stays. A screenshot that is not a PNG picture is left out. Files over 20 MB
are not read.

## Settings file

Settings → Back up settings → "Save settings to a file" saves `devforge-settings-<date and time>.json`, to
bring the settings back later or on another computer:

```json
{
  "format": "devforge-settings",
  "version": 1,
  "savedBy": "5.0.1",
  "savedAt": "2026-12-11T10:00:00.000Z",
  "settings": { "theme": "dark", "density": "compact", "shortcuts": { … }, "siteAllowlist": [ … ], … },
  "rules": [ … ]
}
```

- `settings` holds the theme, density, start tab, shortcuts, site access, how many scans to keep, capture size,
  clean-up and redirect choices. The last open tab and whether the welcome was seen stay with each
  install, so they are not in the file.
- `rules` holds the Network tab's interception rules, and is there only when "Include the interception
  rules" is ticked. Rules can carry headers and mock bodies, so the file passes through the
  [secrets check](#secrets-check) before it is saved.
- Owner mode, the Workspace, saved Builder sections, scan history and performance history are never in it.

"Load settings from a file" checks every value with the same rules as settings kept in the browser and
shows what the file holds before anything changes. A value that is not valid is named and your current one
is kept. "Apply" changes the settings at once. The interception rules are replaced only when "Also replace
my interception rules" is ticked; while capture runs, the new rules apply to the page straight away. A
file that is not a settings file, or comes from a newer version, is refused with the reason. Files over
5 MB are not read.

## What no export can contain

Server-side code and databases, private APIs, credentials, content a page never requested, closed
shadow roots, the content of cross-origin frames (they are listed, not downloaded), HttpOnly cookies, and original sources when no
source map is published. Content that a script builds after an interaction is included only if it is in the page when you export. Use exports only for pages you are allowed to copy.
