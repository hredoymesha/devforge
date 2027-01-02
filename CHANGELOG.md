# Changelog

## 5.1.0

Not released yet.

### Fixed
- Panel: a click on an in-page link such as a heading's `#why-devforge` anchor was taken for a reload.
  The panel said "Page navigated … reset by the reload", cleared the selection and dropped the AI
  answer, though the page had not loaded again (Chrome reports these steps as a page load). A change
  of the `#part` now keeps everything. When Chrome sends no address (a reload, or the same `#link`
  again), the panel asks the page whether it is still the same document. After `history.pushState` in
  a single-page app the answers go, but the picked element stays picked if it is still there.
- AI release gate: the lab extension could not be switched on again, or reloaded, after a run. Chrome
  refuses an unpacked extension with a folder whose name starts with `_`, and the kit wrote its run
  files to `lab-ext/_data/`. They now go to `data/`, and a run removes the old folder.
- Panel: after a reload, a card or list still on screen could pick the wrong element. "Show the element
  on the page" on an AI answer card, or an element link on the Perf tab, picked whatever element of the
  new page had the same number (`button.close` instead of `p.note` in the test). The page agent now
  marks its element handles with a random tag of its own, so a handle from before a reload, or from
  another tab, names nothing and the panel says to pick the element again. The AI tab's answer card
  also goes as soon as the page reloads, not on the next tab change. Page agent version 47.
- Panel: with DevForge open in two windows, Pick and the Builder's place, drag and edit modes turned
  off at once, so a click on the page picked nothing. The page held one port that reached every open
  DevForge panel, and the panel for the other window closed it. The panel now opens the port into its
  own tab, so each window's modes work, and a mode still ends when its panel closes.
- Panel: with DevForge open in two windows, opening or switching a tab in one window moved the other
  window's panel onto that tab. Its selection was cleared with a "Page navigated" note, the AI answer
  went, and its next action ran on the other window's page. Each panel now works on the tab in front
  in its own window, whichever window was used last, and tab changes in other windows leave it alone.
  The Pick shortcut and "Inspect with DevForge" now reach only the panel in the window they were used
  in; before, the other window's panel started picking too.
- Panel: when the Pick shortcut or "Inspect with DevForge" opened the panel, the command could be lost
  and nothing was picked. The clean-up of temporary data, which runs each time the panel opens unless
  Settings say otherwise, could empty session storage before the panel read the command there. The
  command is now read first.
- Panel: Esc did not cancel Pick or the Builder's "Place on page" when they were started from the panel
  or with the Pick shortcut, though the panel said "Esc cancels". Only the page listened for Esc, and
  the keyboard was still in the panel. The panel now passes Esc on; the command palette still closes
  first. After a cancel, by either Esc, the Builder no longer keeps telling you to move the mouse over
  the page.
- Panel: "Page navigated: selection cleared …" also showed when nothing had been selected or changed,
  for example when a new tab opened or a page was reloaded. It now shows only when the load took
  something away: a selection, live edits, Builder sections, a recording or network capture. It also
  goes when you switch to another browser tab.
- Home: after a switch to another browser tab, or when the tab went to another site, Home still said
  "Ready on" the earlier site, and its Site access, Security and Performance cards were about that site.
  They now follow the page in front. The rest of Home is not drawn again and keeps its place.
- Panel: when the Pick shortcut opened the panel on a page with an element already picked, the line
  showed that element ("Selected ...") instead of the Pick prompt. The selection shown again no
  longer covers a newer message.
- AI answers and CSS: "Show the element on the page" only drew the box. An element below the fold
  stayed out of sight, nothing was said, and the panel kept the earlier selection. It now selects the
  element, scrolls it into view and says "Selected …", as the element links on the Perf tab do.
- AI answers: "TTFB 1.60 s, rated poor" passed the check when DevForge had rated TTFB "needs
  improvement", because the check only told good from not good. A "rated …" phrase must now use the
  same word DevForge gave. Plain words such as "slow" or "an issue" still only need to match good or
  not good. Found by the release gate's random double-mistake round, which failed about one run in 28.
- Inspect: an element with Bootstrap utility classes such as `fw-semibold lh-1 text-balance` was
  labelled "Tailwind-style utility classes", because any class starting with `text-` or `bg-` counted
  as Tailwind. Only class names one framework has now count for it. Names both have (`flex`, `mb-3`,
  `text-center`) are labelled "Tailwind- or Bootstrap-style classes", and a breakpoint prefix such as
  Bootstrap 6's `lg:col-10` no longer makes a class look like Tailwind.
- Prototype: pressing "Analyse page and selection" a second time showed no sign that anything
  happened, since the result is usually the same. The button now says "Analysing…" while it runs, the
  result shows the time it was made, and a failed analysis is shown instead of being dropped.
- Inspect: the box a DOM tree row draws on the page stayed there after the mouse left the tree, and
  after the panel moved to another tab. Hovering `<head>` left a "highlight" label in the top-left
  corner of the page. The box now goes in both cases, and a selected element gets its own box back.
- Perf: moving DevForge's highlight box from one element to another counted as a layout shift of the
  page, so hovering DOM tree rows or picking elements raised the page's CLS (0.073 on example.com in
  one hand check). The box now moves with a CSS transform, which Chrome does not count.
- Inspect: hovering a DOM tree row for an element that is not rendered (`<head>`, `<script>`, anything
  with `display: none`) put a lone "highlight" label in the top-left corner of the page. There is no
  box to draw, so the page now shows nothing and the row says "not shown on the page".
- CSS: a shorthand on a stronger rule did not count against a property it sets. On a Wikipedia title,
  `h1 { border-bottom: 1px solid … }` was shown as winning, and crossed out nowhere, while
  `.vector-page-titlebar .firstHeading { border: 0px }` was what Chrome used. Shorthands (`border`,
  `padding`, `font`), logical properties (`margin-inline-start` against `margin-left`, by the
  element's writing direction) and `all` now take part in the cascade, in Matched rules and in what
  Explain shows. When a shorthand's parts come from several rules, Explain names the rule of each part,
  and a property set only inside a `@media` block that does not apply now says so.
- CSS: specificity was wrong for selectors with brackets inside brackets. `a:where(:not([role="button"]))`
  counted as 0,0,0 instead of 0,0,1, so Wikipedia's link colour was put down to the wrong rule.
  `:is()`, `:not()`, `:has()` and `:nth-child(… of S)` now count their strongest selector, `:where()`
  counts nothing, however deep they are nested.
- CSS: a declaration in the style attribute was shown as beating an `!important` rule. The
  `!important` rule wins, as in Chrome.
- CSS: Inherited listed `font-size` as coming from an ancestor when the element's own `font`
  shorthand set it.
- CSS: the Explain buttons were smaller than the panel's other buttons and used the code font. They
  now look like every other button.
- 24 tables in the panel (Inspect selectors, Storage, Workspace, Compare and others) had a column
  with an empty header, most of them the column of buttons, which a screen reader reads as nothing.
  Those headers now have a name only screen readers read ("Actions", "Metric"), and the Tokens
  contrast grid names its colour columns the same way.
- Security: on a panel narrower than 380 px the scan banner stuck out by 4 px and the page scrolled
  sideways, and finding titles in links broke inside a word ("clickjack-ing"). The box for picking a
  finding sat inside the finding's summary line, which screen readers read badly; it now sits beside
  the card. A long badge such as "A05:2021 Security Misconfiguration" wraps instead of sticking out.
- Workspace: the search box's hint was cut off on a narrow panel. It is shorter now.
- Audit: on a panel narrower than 500 px the Issue column got 40 to 70 px and its text broke every few
  letters. Each issue is now a block there: severity and rule on one line, the issue under them across
  the panel, then Select and Explain.
- Site: with "Let each page's scripts run first", Chrome on a busy computer sometimes dropped the first
  address sent to the background tab it had just opened (13 loads in 150 in one test). The page then
  waited 20 seconds and was copied without running its scripts. DevForge now sends the address again
  every second until the tab starts loading it.
- Panel: "Picking cancelled", "Placing cancelled" and the Builder's lines about dragging and editing text
  stayed after a reload, on another DevForge tab and beside another browser tab. They now go with the
  page or tab they were about. The Pick prompt also showed beside a tab where Pick was not on; it now
  goes, and it is back, with Esc in the panel, when you return to the page where Pick is still on.
- Site and Export: a source map written inside a script or stylesheet was missed when it was longer
  than 2,000 characters (600 in the page bundle), which is nearly all of them, so its original files
  were not in the ZIP. Letters outside plain English in a shorter one came out garbled ("cafÃ©"). Both
  are fixed. The Site ZIP's report now names an inline map it cannot read, and one such map no longer
  stops the whole bundle analysis.
- Site: after you went to another page, "Download all site code" without a new scan saved the old page's
  files with the new page's HTML and title. The scan now belongs to the page it was made on, and Download
  scans again when the page, the browser tab or the address changed or the page was loaded again. A ZIP
  under way when you leave the page also keeps the page it was started on.
- Exports: after the Secrets check, the line about the finished ZIP counted the files before the check. It
  now counts what is in the ZIP, and the Site tab says how many files were left out. In the Site ZIP,
  report.json named the wrong place for the page's original HTML.
- Exports: with "Leave those files out" or "Mask them", the README, overview, report and manifest inside a
  ZIP (Site, Export, page bundle, Storage and the site mirror) still described the files as they were
  before the check. They now list what is in the ZIP and say what the Secrets check did.
- Site: Technologies said "Cloudflare" for any site that loads a library from cdnjs.cloudflare.com, and
  "Bootstrap" for Font Awesome from bootstrapcdn.com. Cloudflare is now named only when its own scripts
  come from the site's address. Cloudflare Web Analytics and Turnstile have their own names. A picture
  linked from a WordPress, Shopify, Next.js, Nuxt or Gatsby site no longer makes this site one.
- Tokens: the colour pairs and design tokens of a page stayed after you went to another one. They now go,
  and the tab asks for a new check.
- Network: a request's details showed 0 B when the browser gave no size. They now say "not reported".
- When a page went into the browser's back/forward cache in the middle of a reading, DevForge could wait
  for it forever. It now stops and says that the page has gone.
- In an older Chrome (seen in 116), Pick or a Builder mode started after you went to another page stayed on
  when the panel closed, and the page did not get its clicks.
- Light theme: blue, green and amber text on a highlighted row (the row under the mouse, or the
  selected one) was a little too pale to read well, for example a tag name in the Inspect tree. It is
  darker there now.
- Secrets check: "Mask them" broke the accented letters in a file that is not UTF-8 and dropped the mark
  at the start of some files. It now changes the masked values only. Files in UTF-16 are checked too.
- Panel: after you switched to another browser tab, a slow answer from the tab you left could be taken for
  one of the new tab. The Site tab then said that the page had changed after the last scan, though it had not.
- Site ZIP: when a site had a file and a folder at the same address (`/docs` and `/docs/a.js`), the ZIP
  could not be unpacked completely. The folder now gets a slightly different name.
- Workspace: an item over 25 MB was called saved, but no list showed it again. It is refused now, with the
  reason. An encrypted item is about a third larger, so turning the encryption on could hide an item of
  19 MB. Such an item now stays as it is, and the Owner tab names it. Items that an older version saved and
  hid are counted in one line of the Workspace, where they can be downloaded as files or deleted.
- Workspace: when the disk was full, an item could be called saved although the browser had not kept it.

### Added
- Sources, a new tab: every file the page in front is made of (the page, scripts, styles, pictures, fonts,
  WebAssembly, the manifest, service workers and inline code), as a tree by frame, site and folder, with
  type, size and status. Files inside frames are listed too, also in frames of other sites. Filter by name
  or type, and move with the mouse or the keyboard. The list follows the tab you are on. Click a file
  to read its code in colour, with line numbers and wrapping, and copy any part of it. Pretty print makes
  minified JavaScript, CSS, HTML and JSON readable; the file as it came stays one click away. When scripts
  or styles name a source map, one click lists the original files in it (TypeScript, Vue, SCSS and others),
  in their folders, to read in the same way. An open file can be saved as the server sent it or pretty
  printed, and it and its address can be copied. One folder, or every file, can be saved as a ZIP; its
  README names what could not be read. Nothing is downloaded until you open or save a file, search in
  files, look for source maps, or keep a load to compare with. The original files stay listed when you
  switch to another browser tab and come back. The command palette can go to the file filter, the original
  files and the ZIP button.
- Sources: search in all files at once, for a text or a regular expression, with match case and whole word.
  Results are listed by file and line, and a click opens the file at that place, also inside a minified
  line. A pattern that is not valid is reported before anything is read, one that is too slow is stopped,
  and the panel can be used all the while. Original files are searched too once they were read, and one
  button above the results reads them. Results can be saved as Markdown or JSON; when one of them shows
  something that looks like a key, the Secrets check asks first and can mask it. A note says when the text
  or an option is no longer the one the results are for.
- Sources: where the classes of the selected element are in the CSS files. "Classes in CSS files" in Inspect,
  or a button in Sources, lists each class of the element with every rule that uses it, by file and line, and
  a click opens the file there. Whole names only, also names with a backslash such as `.md\:flex`. Style
  blocks are included, and original CSS, SCSS and Less files once they were read.
- Sources: compare two loads of a page. "Keep this load as A" remembers its files, and after the page was loaded
  again "Compare with A" lists which were changed, added, removed or stayed the same, and which failed to
  load. A file with a new hash or version in its name, such as `app.1a2b.js` and `app.9f8e.js`, is paired with
  the old one; when more than one could fit it is not, and the list says why. A removed file can still be
  read as A kept it. Keeping another load leaves the older A in place until the new one is complete. A is
  never written to disk, and goes when its tab or the panel is closed.
- Sources: what changed in a file between the two loads, line by line. "Show changes" in a changed file lists the
  lines that are gone and new, with the lines around them. Minified code is pretty printed first. The changes can
  be searched, copied and saved as a `.diff` file, after the Secrets check. When two files cannot be compared
  this way, or only white space is different, the panel says so.
- Sources: the files of a page can be kept in the Workspace. "Save to" next to the filter chooses between a ZIP
  file and the Workspace, for a folder, for what the filter leaves and for everything. It takes code and text
  only, at most 10 MB, and says so when it is more. In the Workspace the set opens with its list and code, and
  "Save as ZIP" gives the files back as the server sent them. Big encrypted items open and
  save much faster than before.
- Sources: Find in this file, over the code of an open file, goes from place to place with Enter, Shift+Enter
  or two buttons. Ctrl+F in an open file goes there, because the browser's own search does not look in
  the panel.
- Sources: notes on an open file, in one line that opens. They say what in it looks like a secret, by kind
  and line and never the value, whether its source map is there, is missing or could not be read, and which
  packages are on the page in more than one copy, with "the same version twice" told apart from "two
  versions". A click on a secret marks its place in the code, also in minified code. A button goes on to
  Bundle analysis in the Site tab.
- Home and Settings: when Chrome has no key for Pick, they say "The Pick shortcut is not set" and
  offer a button that opens chrome://extensions/shortcuts. Chrome leaves the key unset when something
  else already uses Ctrl+Shift+U; Edge keeps that key for Read aloud, so there it is never set at
  first. The note goes by itself once a key is set. The Welcome card, Inspect's first steps and the
  command palette now name the key Chrome really has, instead of always saying Ctrl+Shift+U.
- CSS: each declaration in Matched rules has an Explain button. It opens a card with what DevForge
  measured for that property (the computed value, the winning rule and the rules it beat) at once.
  No on-device AI answers it yet: Chrome's built-in AI is turned on per feature only after it has been
  measured against the release set. Until then "Send to chat" copies a prompt built from the same
  evidence, and a reply pasted back is checked claim by claim before any of it is shown. The card says
  "Verified", "Verified with notes", "Blocked" with the reason, or "Not enough evidence"; each claim is
  marked "verified", "not machine-checked" or "removed" in words, not colour alone. Checks lists every
  check with a Markdown copy, and Save this case keeps the question and answer in the Workspace.
- Audit: each accessibility issue has an Explain button. The card opens under the issue with the
  audit's own fix, and for low contrast the nearest text colour that passes, computed by DevForge.
  A suggested fix must be an attribute that fixes that issue on that element; a file name, a link or
  the wrong attribute blocks the answer.
- Security: each finding has an Explain button next to Copy finding. Its card holds the finding's
  title, what DevForge saw and where, the severity and status, and DevForge's own fix; an answer has
  to name the header or cookie the finding is about.
- Perf: a row of Explain buttons under the vitals tiles, one for each reading the tiles show (LCP, CLS,
  INP, FCP, TTFB) and one for the longest animation frame. The card states the time as the tile shows
  it, and an answer with another number is blocked.
- Compare: a Summarise button next to Save Markdown and Save JSON. Its card lists what changed as
  counts, added and removed headings, changed variables, notable load changes and the screenshot share
  as the tab shows it (two decimals), and a summary with another count is blocked.
- Guide: a question box under the intro. Ask the Guide opens a card with the three tab cards that share
  the most words with the question. A question that no card shares a word with gets a plain message
  instead of a card of guesses.
- 👍/👎 on an answer are kept in this browser only (Settings → Temporary data shows them and "Forget
  answer votes" removes them).
- AI tab: "Ask on this device", above the prompt builder. A question about the picked element opens the
  same card, with the element as Inspect reads it (selector, size, font and colours, role and name, its
  text) and its markup as page data. It is read-only and never asks for a fix. Like the Explain buttons,
  no on-device AI answers it until the Chrome check; it is kept to Chrome AI and the larger DevForge
  Engine packs.
- Settings → On-device AI: Engine (Auto, Prefer Chrome AI, Prefer DevForge Engine, Off), Strictness
  (Balanced, Strict, Developer), Explanation level (Beginner, Expert) and whether model downloads are
  offered (never on a Save-Data connection). When Chrome can download its model, a Download button
  starts it, with progress; Chrome does the download, not DevForge. Packs and the Slow CSS helper come
  with the DevForge Engine and are not in this version.
- Home: an "On-device AI" card says whether Chrome's built-in AI is ready, can be turned on, or is not
  available here, and opens Settings → On-device AI.
- Answer cards, once an on-device engine answers: an answer that fails a check goes back to the model
  once or twice with the parts DevForge rejected, and the new answer is checked from the start. It
  stops when the same check fails again. The card says "repaired once" when that happened. An answer
  that takes too long (60 seconds; 3 minutes for the Lite pack) is stopped and the next engine in the
  order answers, and the card names the engine tried first and why. An answer written at under 3
  tokens a second stays, with a note that Send to chat may be faster.
- Answer cards keep checked answers for the browser session (in memory, never on disk). The same
  question about the same facts opens with the kept answer, checked again by the gate, and says "kept
  from earlier in this session"; Ask again asks the model afresh. A page that loads again, or a tab
  that closes, takes its answers with it, and "Clear temporary data now" removes them all.
- Chrome's built-in AI now answers the Explain buttons in Perf, Summarise in Compare, the Guide's
  question box, Ask on this device and the AI tab's page performance question, on a computer where
  Chrome's model is ready. These five passed the release check on a computer that qualifies: no wrong
  answer reached the card, and 9 answers in 10 took 6.3 seconds or less. CSS, Accessibility, Security
  and the slowest requests question stayed under their pass marks, so they keep the facts card and
  Send to chat. Home and Settings → On-device AI list the tasks Chrome AI answers.
- The AI tab has two questions about the whole page: "What performance issues exist on this page?" and
  "What are the slowest network requests?". No element needs to be picked. The card shows at once what
  DevForge measured: each Core Web Vital, worst first, or the five slowest requests by path, with query
  strings and hashes left out. The release check has cases for both, and for Ask on this device.

### Changed
- Inspect: the box a hovered DOM tree row draws on the page was always labelled "highlight". It now
  names the element and its size the way pick mode does (`p 330×48`, `div#menu 240×600`). The boxes
  from Audit's "Show" and the Perf LCP element get the same label. A selected element is still
  labelled "selected".
- Answer cards: an evidence id the model writes into a sentence, such as "(E2)", is left out of the
  sentence, since the E2 button beside it already shows that evidence. Addresses and selectors that
  DevForge writes between backticks are shown as code, without the backticks.
- Inspect keeps its search text and mode, and the AI tab its question and last answer, when you go to
  another tab and come back. An answer still being written when you left is asked for again when you
  return. When the page navigates the answer goes, since it was about the old page; the question stays.

### Known limits
- Sources: a line over 2,000 characters is shown in pieces, marked in the number column, unless Wrap is on.
  Copying gives the real line.
- Sources and Site: while the Secrets check reads a very big ZIP (over 100 MB), the panel does not answer
  for a few seconds.
- Sources: a search looks in original files only after they were read, lists the first 5,000 results, and pauses after
  reading 50 MB.
- Sources: the classes of an element are looked for in files and style blocks. Rules that a script adds to the
  page and style blocks inside a shadow root are not included. In SCSS and Less a name that is put together,
  such as `&-name`, is not found, and Sass files without braces are not searched. Of one class at most 100
  places a file are listed; the panel says how many more there are.
- Sources: two loads are compared by what the server sends when A is kept and when the button is clicked, not by
  what the page itself got. Pictures, fonts, sound and video are compared by address, size and status only,
  and not at all when the browser does not tell their size. At most 50 MB of a load and 8 MB of a file are
  read; the panel names what was left out. A hash in the name of a folder is not recognised.
- Sources: a file with more than 200,000 lines is not compared line by line; the panel shows its size and hash
  in both loads. Pretty-printing two very big minified files (8 MB each) took about 400 MB of memory for a few
  seconds in our test.
- Sources: original files are listed only after you ask for them, and only where the site gives source maps.
  Pages of the browser itself, such as a new tab, cannot be read.
- Sources: notes find secrets by their shape, so they can miss one or name something harmless. Packages in
  more than one copy are found only in source maps that were read, and the maps do not always show whether
  two copies are the same version; the note says so then.

### Development
- `tools/ai-eval/` is the release gate for the AI features: 82 cases with known answers, an answer
  check that blocks wrong or page-steered answers, and ten stages a release must pass. CI runs it with
  a fake engine. The 27 MB engine is not kept in git; `fetch-vendor.js` rebuilds it from npm and checks
  every file against its pinned SHA-256. The cases are built from DevForge's own data: the issues the
  accessibility audit reports, the security scanner's findings, the Perf tab's vitals and Page Compare
  results. A saved baseline is compared only with runs of the same golden set and the same prompts.
  The answer check accepts a number that is an attribute value in the element's markup
  (`tabindex="3"`), and an accessibility fix must name the element that has the issue. Words such as
  good, poor, slow or issue next to a Core Web Vital must match how DevForge rated it, whether the
  answer writes the short name (CLS) or plain words (layout shift): in the release run Chrome AI once
  called a page's layout shifts an issue while CLS was rated good, and that answer is now blocked.
- The page agent has `cascadeFor(element, property)`: the declaration that sets one property on the
  element, the other rules that set it, the style attribute, or the ancestor the value is inherited
  from, with a note when a stylesheet could not be read, a shorthand sets it, or the value is the
  browser's default. A browser test checks it against Chrome and the 10 CSS cases of the release set.
- `lib/aipreview.js` tries a suggested CSS fix on a copy of the snippet in a hidden box inside the
  side panel (never on the page) and measures whether it works. It refuses `url()`, `@import` and
  similar values before anything renders. The release gate's lab page uses the same file.
- `panel/aievidence.js` builds an AI task from the data a tab shows: the cascade of a picked element,
  an accessibility issue, a security finding, one vital, or a Page Compare result. An accessibility
  contrast issue now carries the colours it measured, and its task gets a text colour that passes,
  computed by DevForge instead of asked of the model. A compare task writes the screenshot share the
  way the Compare tab does (12.00 %), so a small change no longer reads as 0%.
- `panel/aiengine.js` asks Chrome's built-in model (the Prompt API) through one primed session that is
  cloned for each task. It never starts a model download except from a click, leaves the page text,
  CSS and markup out of a task (whole, never cut) until the prompt fits, and reports each way a task
  can end (stopped, too big, model removed, not supported) as a plain message. `lib/aistream.js` reads
  the streamed JSON so the headline and finished claims can show before the answer ends. Nothing in
  the panel calls it yet; the e2e suite drives it with a stand-in model.
- The release gate can run the golden cases through that engine in branded Chrome
  (`--engine chrome --connect`, see `tools/ai-eval/README.md`). A run with the stand-in model, or with
  a `LanguageModel` that is not Chrome's own, never clears a release.
- Chrome AI is asked for a short answer on one line: a headline of at most 12 words and up to two
  claims of at most 10 words each. In a release run on a computer that qualifies, its model wrote
  about 42 characters a second, so a full answer took 10 seconds at the median. Send to chat and the
  other engines keep the full prompt. The release gate's Chrome run asks one untimed answer first, so
  Chrome's model load is not timed (as Lite's is not), and lists when the answer card first showed
  part of each answer.
- The layout and accessibility sweeps also open the answer card in Security (after a passive scan),
  Perf and Guide.
- `npm run package` leaves out `desktop.ini`, which Windows writes into folders it shows. Packaging an
  unzipped source copy on Windows could fail when Explorer removed one mid-run, or put it in both
  ZIPs. The live check's package audit now fails a ZIP that has one.

## 5.0.1

Released on 17 December 2026.

### Fixed
- Network: with a redirect rule or a header rule, every request with a body that a page sent through
  fetch (POST, PUT, PATCH) failed with "Failed to fetch". It is now sent with its body. XMLHttpRequest
  was not affected.
- Site: a source map that the server sends as JSON was saved in the Site ZIP as `.map.json`, so the
  script's `sourceMappingURL` pointed at nothing and Bundle analysis found no map. It keeps `.map` now.
- Site, Bundle analysis: two lines read "null" when there were 50 files or fewer and no notes.
- Prototype: a page was called Bootstrap (or Tailwind) when many elements used common class names such as
  `card`, `row`, `btn` or `flex`, and real Bootstrap CSS was missed when its class names were rare. The
  framework is now named from its own CSS (`--bs-` and `--tw-` variables, selectors only it uses) or a file
  named after it. Class names count only when that finds nothing and some CSS cannot be read, and then
  only names unique to the framework.
- Exports, AI prompts and the Security script scan missed credentials whose value has symbols or spaces
  (`password = "p@ss w0rd!"`) and unquoted ones in .env, YAML and INI files (`DB_PASSWORD=...`,
  `api_key: ...`). They are found and masked now. Code and labels next to such names (`user.token`,
  `"Enter your password"`) are still left alone.

## 5.0.0

Released on 15 December 2026.

### New
- Builder tab: add ready-made sections (navbar, hero, features, cards, pricing, testimonial, FAQ, contact
  form, footer) to the open page. Pick one, point at the page and click; a blue line shows where it goes.
  Sections take the site's font, colours and button corners (round-ended buttons included, read from the
  buttons a person can see, with coloured ones ahead of black and grey controls) unless that is
  turned off, read again each time a section is added, so a page that switched to a dark theme is matched
  as it is now. On a page whose CSS is Tailwind they can use its classes instead, with a note on which
  classes the page lacks. Each placed section can be previewed at 360, 768 and 1280 px. Placed sections can
  be moved (Up and Down in the list, or dragged on the page: press anywhere on a section and move, a gap
  opens where it will land and the page scrolls near the window's edge), copied, hidden and removed. Their
  text can be edited right on the page, and with "Also the site's own text" (off by default) so can the
  text of the site itself: the piece of text under the mouse is edited and the links and icons next to it
  stay as they are. Each section has a style panel for its background, text and button colours, corners,
  spacing and text alignment, shown on the page while a slider moves, and a code box with its HTML and
  extra CSS: what is typed shows on the page after a short pause and is cleaned by the same rules as the
  library (no scripts, event handlers or outside addresses, and the CSS only reaches that one section).
  Undo and Redo cover every Builder change, and the panel lists the changes made.
  Copy any section as HTML with its CSS, or as Tailwind HTML. "Copy code" copies a placed section as it is
  now, with its edited text, style and extra CSS. "Save" keeps a section in the Workspace; Builder lists the
  saved ones, and each can be placed on any page again with its style. When a site built with React, Vue or
  the like draws a part of the page again and drops a section, Builder puts it back in the same spot. It
  stays off when the site went to another address (until it comes back there), when the spot is gone, or
  when the site keeps removing it; the list says which, and "Put back" places it again. A reload still
  removes every section from the page. "Download ZIP" saves the sections on the page, top first and as they
  are now, as a plain HTML page with one CSS file, and as React, Vue and Web Component code; hidden sections
  are left out. "Copy CSS patch" copies that CSS file. Both go through the secrets check. "Before and after"
  takes a picture of the window without the sections and one with them, shows them side by side, and
  "Download pictures" saves both and one with the two next to each other.
- Automate: "Playwright test" and "Cypress test" save the workflow as a test file to run outside the
  browser. Each step uses the same selectors and fallbacks as the DevForge runner, and the start address
  has its tokens and passwords taken out. Both files go through the secrets check.
- The Security tab knows more outdated libraries: jQuery UI, Handlebars, Underscore, Vue 2 (end of life)
  and Axios, and two more jQuery advisories (CVE-2015-9251, CVE-2012-6708). The jQuery UI file on
  code.jquery.com is recognised by its path.
- Audit → "Unused CSS": for each stylesheet, how many style rules match nothing on the page right now, and
  which. It is labelled as a guess, since a rule can be for another page, a closed menu or content that
  loads later. States such as :hover and parts such as ::before are left off a selector before it is
  tested, and rules for print or other screen sizes are counted apart. Stylesheets from another site that
  the page cannot read are named. "Download the list" saves the selectors as a text file.
- Network → "Other sites this page uses": the requests in the list grouped by site, with the number of
  requests, the data, what kind of files and the host names. Sizes a site hides from the page are shown as
  unknown, not as zero.
- Compare tab (Page Compare): take snapshot A of the open page, change it or open another address, take
  snapshot B, and see what changed: the title and meta tags, element counts, headings, text, links, images,
  scripts and stylesheets, the computed styles of the main elements, colours, fonts and CSS variables, load
  times, and the visible area pixel by pixel. "Save Markdown" and "Save JSON" go through the secrets check.
  The snapshots stay, also when the panel is closed or opened in another window, until "Clear both" or
  until the browser closes; they are kept in memory only.
- Compare: "Save A to a file" and "Load A from a file" (and the same for B) keep a snapshot as a JSON
  file, to compare a page with how it was on another day. A loaded file is checked field by field.
  "Open and take B" opens a typed address in the same tab, waits until it has loaded, and takes B; only
  http and https addresses are opened.
- Site tab, "Mirror this site": copies up to 50 pages of the site in the open tab, with their styles,
  scripts, images and fonts, into one ZIP that works when opened from disk. It follows only links to the
  same site, reads one page a second (longer if robots.txt asks), skips what robots.txt keeps out, and
  stops on Cancel, at 150 MB or after 15 minutes, saving what it has. It starts only after you tick that
  you own the site or may copy it. The ZIP goes through the secrets check. For sites that build their
  pages in the browser, "Let each page's scripts run first" loads each page in a background tab and copies
  it as it looks then, without its scripts.
- Settings → "Back up settings": save the settings, and if you like the interception rules, to a JSON file,
  and load such a file on this or another computer. A loaded file is checked value by value and shown before
  anything changes; the rules are replaced only when you tick that box.
- The command palette (Ctrl+K) also finds parts of the tabs, such as "Network › Interception rules" or a
  common problem in the Guide, and jumps there. "Open CSS" and the other tab commands can be found by what
  the tab does. With no interception rules, the box in "Back up settings" now says so instead of showing (0).
- The welcome card on Home offers three first steps: pick an element, build a page in the Builder, or read
  "First 5 minutes" in the Guide. It stays until "Got it", and the Guide can bring it back. Home also has a
  "Build a page from sections" tile.
- An encrypted export ZIP can be sealed with the Owner key while Owner mode is unlocked, instead of a typed
  passphrase. It opens in `tools/decrypt.html` with the Owner passphrase, which the page asks for by name.
  Each file gets its own key, made with HKDF from the Owner passphrase's key material.
- Guide: the cards and common problems show an arrow that turns when they open, and each part has room above
  its heading. A few button names in the text now match the panel ("Mask them", "Download ZIP + report"),
  and the Data card no longer mentions a copy button that tab does not have.
- The panel opens at Home. Settings → Appearance can switch back to opening at the last tab.
- The panel font is Source Serif 4, shipped inside the extension, so it looks the same on every computer.
- `npm run e2e:layout` opens every panel from 247 to 1280 px (the narrowest panel at 150% zoom up to a wide
  one), in both densities, and fails when the panel scrolls sideways, something is cut off or overlaps, a
  short word or number is split across lines, a field hint is cut, or a checkbox is squeezed. It runs in CI.
- `test/fonts.test.js` fails when a font family is set anywhere but the two tokens in `sidepanel.css`.

### Fixed
- Export ZIP, Site download: sites that send a file only to requests from their own pages (apple.com does
  this for its fonts, answering "404") gave nothing: 0 of 81 files on apple.com. DevForge's downloads now
  carry the page's origin as `Referer` (for example `https://www.apple.com/`, not the page path), as the
  browser does. See PRIVACY.md.
- Export ZIP: every format of every font weight was downloaded (woff2, woff and ttf of each), so on
  apple.com fonts the page never uses filled the 80-file limit before any picture. Now one file per face
  is downloaded, the first format Chrome can use, and weights the page never loaded come after the
  pictures.
- Screenshot → Full page: a sticky side box (Wikipedia's Appearance menu, for example) that reached below
  the first screen was cut off. It now comes out whole; fixed header bars still show once, at the top.
- CSS tab: on pages with large stylesheets it showed "Analysing CSS" for up to 10 seconds per element
  (github.com about 7, youtube.com about 10). It read every stylesheet again for each inherited text
  property and each parent element. Now a rule whose selectors cannot match is skipped in one step, and
  the parents are tested only against the few rules that set an inherited text property. On github.com a
  pick now takes about half a second, with the same result (checked on 480 elements across 12 sites).
- Export ZIP: when there was no `preview.png`, the README gave a vague reason. On theguardian.com the cookie
  box fixes the page in place, so a part further down cannot be scrolled to. The README now says that the
  page did not scroll to the part and that closing such a box and exporting again helps.
- Screenshot → Selected element said "Element is empty or outside the viewport." for both cases. It now
  tells them apart: a part the page would not scroll to (with the same cookie box advice), or a part with
  no size, such as one hidden after it was picked.
- Pictures listed in a `srcset` without a space after the comma (`a.jpg 1024w,b.jpg 1536w`, as on
  bbc.com) were read as one wrong address, and an address with commas in it (`w_40,h_40` on image CDNs)
  was cut in two. Export ZIP, the site copy and the Site tab now read a `srcset` the way the browser does.
- The green line under the tabs kept naming the part picked on another browser tab after you moved to
  a new one, and a part chosen with the Inspect search, the DOM tree or Parent/Child was not named there
  at all. Now it always names the part DevForge is working on.
- The "learn more" link on cookie findings in the Security tab pointed at a page MDN does not have
  (`/docs/Web/Web/HTTP/Cookies`).
- Screenshot → Full page: on systems that show scroll bars (Windows, Linux) each slice carried a piece of the
  window's scroll bar, so the picture had a broken grey strip down its right edge. The slices are now cut to
  the page without the scroll bars.
- On a page with smooth scrolling (`scroll-behavior: smooth`), the preview picture in an Export ZIP could
  come out blank right after picking, because the page was still gliding. Screenshot's "Selected element"
  and "Full page" had the same problem. They now jump straight to the place and wait until the page stops.
- Export ZIP: the files in `html/svg/` held only the text "[object Object]" instead of the SVG. This
  was wrong since 4.2.0.
- Export ZIP: the HTML and CSS files pointed at `assets/…` from inside `html/` and `css/`, so the saved
  pictures and fonts were never found, and image addresses with `&` in them were not pointed at the saved
  file at all. They now point at `../assets/…`, and `html/standalone.html` shows the saved pictures and
  fonts with no network.
- Export ZIP: on a part with many responsive images, the 80-file limit was used up by image sizes and the
  web fonts were left out without a word. Fonts and the picture each image shows now come first, and
  every file left out is listed with the reason. The README also says "1 fragment refers" and "2 items
  are" where it said "1 fragment refer" and "2 items is".
- Automate's "Export" and "Export JSON" saved the workflow and the extracted values without the secrets
  check that every other download goes through. They now go through it.
- The secrets check said "1 value that look like secrets". It now says "1 value that looks like a secret".
- Going to another page and back while Pick (or a Builder mode) was on: the page came back from the
  browser's back/forward cache with Pick still on and its clicks swallowed, and Chrome listed "Unchecked
  runtime.lastError … back/forward cache" for the extension. The modes now end when the page is hidden.
- Data: link text from separate blocks keeps a space between them, and icon and image links use their
  `aria-label` or `alt`. Repeated cards no longer picks the meta tags in `<head>`.
- Tokens: colours written as `oklch()`, `oklab()` or `color(srgb …)` are measured. Gradient and see-through
  text is reported as such instead of being measured against white. A 9999px radius shows as "full (pill)".
- CSV files start with a byte-order mark, so Excel reads accented letters correctly.
- Recreate: a border side with a style but zero width stayed zero in the copy (it became 3px), and the
  similarity line no longer repeats its own name.
- Audit: the highlighted button follows the view on screen, and Performance timings are rows, not JSON.
- Table headers sit at the very top while scrolling; rows showed above them. The Security banner and
  selection bar reach the panel edges in both densities.
- The "Page navigated" notice clears when you move to another tab. Errors stay until dismissed.
- A tab Chrome hides from DevForge is named "Current tab (no access)" instead of "tab 123".
- Inspect shows the whole font stack and a dash, not "null", for a missing role or name.
- A tab picked while the panel was still starting was replaced by the start tab.
- Cache export said "NaN file(s)". Counts across the panel now read "1 file" and "3 files".
- Perf says "not reported" when Chrome does not name the element behind a layout shift.
- Perf opened in the first moment after the panel opens kept its reading apart from the page's earlier
  readings, so the history chart was missing.
- Prototype says what state it is in before and after a pick, Analyse and Reset.
- Shortcut boxes show the browser's own keys, and the command palette finds commands by more words. The key
  no longer gets cut off in a 370 px panel; hovering it says Chrome sets it.
- CSS: a rule that sets many custom properties (Tailwind's `--tw-*` defaults) folds them behind one line.
  The variables list shows the ones the element reads first, folds the rest, and can be filtered.
- The command palette button said "⌘K" on Windows and Linux too. It now says Ctrl+K there and ⌘K on a Mac.
- Recreate: a link whose colour matched the text around it came out in Chrome's link blue. Values the browser
  sets for a tag itself (a link's colour, a button's font) are now written out instead of left to inheritance.
- Data → Links reads `aria-labelledby` and shows "(no text)" for a link with nothing to read.
- Home: the cards in the last row widen to fill it, so no row ends in an empty cell.
- The count on the overflow button sat against the panel edge. File fields use the panel's own button style.
- At 125% and 150% zoom the narrowest panel scrolled sideways. Wide tables now scroll in their own box there,
  and the shortcut list puts each box under its action.
- Tables use figures of equal width, so numbers line up.
- Security: the Advanced confirmation showed even at the Standard level. It now appears only for Advanced.
- Export → capture 3 widths: on older Chrome a window taller than the screen stopped the 1280 px picture and was
  left narrow. The resize now falls back to the screen height, and the window gets its width back.
- Export → capture 3 widths and Builder's preview work in a maximised window too (it was skipped). The window
  is maximised again afterwards.
- Opening the panel on a page that still held DevForge's code from before an update or reload logged
  "Identifier … has already been declared" and kept three old helper files. They are now replaced too.
- Opening the panel at its usual narrow width logged "ResizeObserver loop completed with undelivered
  notifications". The tab bar briefly lost every tab name before the first panel was chosen; it now waits
  for that panel.
- Builder: two sections of one kind placed with different colours (for example one saved on another site)
  both took the colours of the last one. Each now keeps its own.
- Builder: placing a second kind of section undid some rules of the first, so a hero lost its 80px padding
  and showed 48px once a pricing table was added after it.
- Builder: on sites that style links with heavy rules (Wikipedia), a section's button text took the site's
  link colour and became blue on blue. Sections on the page now win over such rules; copied code is unchanged.
- Export: the blue selection box showed up in preview.png and the 3-width pictures. It was hidden for the
  picture, then drawn again when the page scrolled or the window was resized.
- Site → Download all site code: the snapshot (index.html) opened from disk without styles on sites that
  serve CSS from a script address (Wikipedia's load.php), and without icons drawn with CSS masks. Files are
  now saved with the ending their type calls for, and small SVG icons and fonts are written into the
  stylesheets that use them. A url() in a stylesheet with no known file ending now counts as an image.
- Site → Download all site code and Mirror this site: in Chrome 158 and later the Extensions page showed
  an "Errors" button after a copy of a page with `onclick` and the like ("Executing inline event handler
  violates the following Content Security Policy directive"), though nothing ran. The panel now renames
  those attributes while it reads the page, and the saved copy has them as the page did.
- Export ZIP, `data/selectors.txt`: the "JS path" line lost the backslash of a CSS escape, so for a part
  with an id or class such as `tw:card` (`#tw\:card`) the pasted line failed with "is not a valid
  selector". The selector is now written as a JSON string.
- Markdown tables (Compare, the Export ZIP README, Data → Markdown): a backslash in the text was read as
  an escape, so `a\|b` showed as `a|b` and a pattern such as `\d+\.` showed as `\d+.`. Backslashes are
  now escaped as well as pipes.

### Changed
- Store name "DevForge: Web Dev Workbench". CI runs on `next` as well and uses checkout 7.0.1 and setup-node
  7.2.0 (Node 24 actions), pinned by SHA.
- The page agent is version 38.
- Owner mode, security model, export and live check docs rewritten in shorter sentences.
- Settings: the capability table is split into "Works fully", "Works with limits", "Only in some cases" and
  "Not possible in an extension", and each result label is explained on its own line.
- Development only: an end-to-end check uses every button, list, tick box and field on every tab, with a
  part of the page selected, and fails on any error in the panel or the page.
- Development only: CI installs Playwright 1.66.0, so a new Playwright release cannot change a test
  result without a commit.
- Development only: npm overrides move `cross-spawn` to 7.1.2 and `minimatch` to 11.0.10 (advisories in the
  copies ESLint pulls in).

## 4.5.0

The first version prepared for the Chrome Web Store. No new tools.

### Permissions
- `activeTab` is removed. With site access "On click", the toolbar icon, the right-click entry or a shortcut
  gives DevForge the tab, screenshots included. Checked in Chrome 116, 130 and 158. No permission was added.

### Fixed
- With "On click" access, tools waited forever on a tab DevForge could not reach. They now stop at once and
  say how to give access, with the right advice for browser pages and local files.
- File pickers in Export and Site and the clean-up menu in Settings ran past the edge of a narrow panel.
- Home said "Nothing leaves your browser". It now says nothing is sent unless you start it.
- Playground showed "undefined" for a language missing from an AI reply. (Also in 4.4.2.)
- The Audit table split short words letter by letter. (Also in 4.4.2.)
- Recreate on more than 2,500 elements stopped part-way. It now asks for a smaller part first.
- Data said "0 row(s)" when it found nothing. It now says what it looked for.
- The note in an encrypted export pointed at a folder store users do not have.
- CSV exports escape the header row too.

### Changed
- AI → *Copy & open* no longer puts the prompt in the site's address; you paste it yourself.
- Page agent version 16.
- New look: neutral greys, one accent, one spacing and one type scale, three button kinds. Settings has a
  Comfortable / Compact density choice.
- The version shows in the toolbar tooltip, the panel header and a new About card in Settings.
- Settings, the README and PRIVACY.md give the same reason for each permission, and a test keeps them in step.
  PRIVACY.md explains the one address DevForge never loads (`cdn.tailwindcss.com`, in a Tailwind export).

### Development
- `tools/livecheck/` opens a release ZIP in Chromium, visits every panel and writes an HTML report.

## 4.4.2

### Fixed
- A Security scan and the Site ZIP give a plain reason when the page agent returns nothing, instead of a raw
  script error. The Site ZIP still saves every other file.

## 4.4.1

### Fixed
- The SARIF checker lists bad runs, rules, results or locations instead of stopping.
- The page bundle's `_manifest.json` gives text sizes in bytes, not characters.
- Two unused agent parameters removed; a unit test for `__proto__` header names now tests what it says.

## 4.4.0

### New
- Component code: React, Vue, Web Component or a small Vite project, built from computed styles.
- Three widths: pictures of the part at 360, 768 and 1280 px, with the media queries that apply.
- Compare two exports: files added, removed and changed, as Markdown or JSON.
- Bundle analysis in Site, from source maps.
- OpenAPI and TypeScript guessed from captured JSON. Values are never written out.
- Storage: browse, edit, delete and export IndexedDB and Cache Storage; unregister service workers.
- SARIF 2.1.0 export and an OWASP ASVS 4.0.3 chapter view for Security findings.
- Encrypted export (PBKDF2-SHA256, AES-GCM), opened offline with `tools/decrypt.html`.
- Sites DevForge worked on, kept in session storage only.
- Resources that load later are saved in `loaded-later/`. API calls are listed, not sent again.

### Changed
- Page agent version 15. Guide cards cover the new features.

### Permissions
- No new permission. The debugger permission and `devtools_page` are not used.

### Known limits
- Component code has no event handlers or state. Three widths needs a normal (not maximised) window.
- Bundle sizes are estimates; indexed source maps are skipped. OpenAPI and types are guesses.
- SARIF and ASVS work at chapter level. Encrypted exports open with the passphrase only.

## 4.3.0

### New
- Guide panel: a plain-English manual with a card per panel. A test fails when a panel has no card,
  a sentence runs long, a term has no glossary entry or a named button no longer exists.
- Security hardening helpers: a CSP Report-Only suggestion from what the page loaded, and SRI hashes
  for third-party files, downloaded twice to catch files that change.
- Check again on header and exposed-path findings, through the same request gate as a scan.
- `npm run package` builds reproducible extension and source ZIPs with `.sha256` files.
- PRIVACY.md, checked against the manifest and the code by a test.
- Capture self-check: warns when the page replaced `fetch`, `XMLHttpRequest` or similar first.

### Changed
- Saved settings, rules, history and Workspace records are checked when read (`lib/stored.js`). Bad values
  fall back to defaults and Settings lists what was ignored. Settings carry `schemaVersion` 2.
- ZIP files are compressed where the browser supports it; media and archives are stored as they are.

### Fixed
- A hostile stylesheet could freeze the panel through slow regular expressions in the Site rewrite.
- ZIP and Site file names could carry NUL, colons, trailing dots or direction-override characters.
- A page could break the agent by naming form controls `getAttribute` or `parentElement`. The agent now
  reads elements through prototypes, and ESLint enforces it. Agent version 13.
- A script with the id `__df_bridge` was hidden from the scripts list, exports and the scan.
- Pick mode stayed on after the panel closed.
- Browser tests failed on Chrome 158 because of how it reports inline handlers in parsed copies.
- Development only: `minimatch` pinned to 11.0.5 over an advisory in ESLint's copy.

### Tests
- Seeded fuzz tests for the private-address check, CSS rewriting, ZIP paths, secret detectors and the
  hostile-page DOM copy. A failing run prints its seed.

### Security
- Every CI action is pinned to a commit SHA, and `npm run check` verifies the vendored files' SHA-256.
- Exports and AI prompts are scanned for credential-like values first; you choose to mask, keep, leave
  out or cancel. Values are never shown.
- Extension pages enforce Trusted Types with two named policies.

## 4.2.0

### New
- Export → Selected part gives everything readable for the part: HTML in several forms, SVGs, the CSS
  that applies, related script code (found by parsing), forms, links, images, assets and a README.
  Picking the whole page exports the page instead.
- Site → Download all site code adds the manifest, service workers, page data and an overview.
- `docs/EXPORTS.md` and the `npm run e2e:exports` suite.

### Fixed
- A contrast ratio that only rounded up to 4.5:1 passed. Grading now uses the exact ratio.
- The scan trend merged one check firing on two addresses.
- ZIP entry names could escape the folder or repeat. First ZIP writer tests.
- `npm run e2e` needed a Git history; `npm run check` and the lockfile version disagreed.

### Changed
- Documentation rewritten and shortened. Security notes moved to `docs/SECURITY-MODEL.md`.

## 4.1.1

### New
- Security: a results banner, a trend against the last saved scan, finding selection with
  acknowledge, export and copy, and automatic saving of scans.
- Network: save and compare captures; copy as cURL, Python or Node.
- Perf: a history chart per page for LCP, FCP, TTFB, INP and CLS.
- Tokens: a contrast checker, a page-wide colour pair scan and a palette matrix.
- Export → Page bundle: any mix of page code, network data, storage and element details in one ZIP.
- Prototype tab: try style changes on the live page without editing it, then export them.
- Recreate: a token-aware build measured against the original.
- Owner: passphrase re-check after 5 minutes for sensitive actions, and passphrase change.
- Home status cards; Settings for site access, capture limits, scan history and a self-test.

### Changed
- All-sites access is a required host permission. `debugger` is still not requested.
- Network capture hides its state from pages, and its limits can be set.
- Per-site history is stored under salted hashes, not addresses.

### Fixed
- The first acknowledgement in a session did not show until the tab was reopened.
- Prototype: applying while "Show original" was on, and a late auto-apply, misbehaved.
- "Save capture" refused when the panel had not polled since the last request.

## 4.1.0

### New
- Security tab as a layered assessment (Passive, Standard, Advanced) for sites you may test, with
  evidence, impact, safe verification steps, fixes, attack paths, a plan, coverage and reports.
- A request gate: same-origin, GET or HEAD, no cookies, a budget, pauses, a log, no redirects.
- Optional `cookies` permission, asked for in the Security tab, for exact cookie flags. Values are never read.
- Home tab, icons on every tab, and a compact tab bar on narrow panels.
- Network security filters; captured requests feed the Security tab.
- `package.json` scripts, 67 unit tests and a Chromium end-to-end suite.
- Owner mode seals detailed scan diagnostics behind a local passphrase. `docs/OWNER-MODE.md`.

### Security fixes
- Hostile pages could read the capture secret by replacing built-ins. Fixed and tested.
- Redirect hops to private or loopback addresses are blocked by a `declarativeNetRequest` session rule
  (new permission, block-only, only for DevForge's own requests).
- The private-host check parses every address form and refuses local admin ports.
- Downloads revalidate instead of trusting the cache; `rel=opener` and named targets are reported.
- Optional Workspace encryption and more Owner controls.
- Agent fixes for slow regular expressions, a script-free save that kept live markup, forged events,
  unlimited `fetchInPage` and several crashes.
- Accessibility fixes, `npm run a11y` with 0 violations, ESLint and a read-only CI workflow.

### Security
- The capture log is no longer readable from the page (`window.__dfNet` is gone).
- Downloads do not follow redirects unless you allow it in Settings.
- The private-address guard fails closed when the page address is unknown; `localhost.` counts as private.
- Two slow detector regexes are bounded; messages and saved reports are checked before use.
- Dark-theme primary buttons meet text contrast (6.4:1, was 3.0:1).

### Fixed
- Network redaction hid harmless keys such as `author`; keys are matched by word now.
- Page-derived downloads could follow a redirect into a private address.
- "Fetch blocked stylesheets" lacked the private-address guard.
- An XHR aborted during a latency rule was still sent.
- Automate `navigate` steps accept only http and https.
- The header check failed on servers that reject HEAD; it retries with GET.

## 4.0.0

### New
- Network interception rules: block, mock, delay, set headers or redirect page requests.
- Network tab rebuilt: live list, filters, waterfall, timing phases, GraphQL names, edit and replay,
  copy as cURL, fetch or PowerShell, HAR export, capture from page start, WebSocket and EventSource.
- Perf tab: Core Web Vitals with the elements behind them, interaction breakdown and a frame profiler.
- Mutations tab: a timeline of DOM changes with export.
- Storage tab: local and session storage, script-visible cookies, IndexedDB, caches and quota.
- Tokens tab: colours, type, spacing, radii and shadows as CSS, SCSS, design tokens or Tailwind.
- Inspect: framework components and props, quick edits with undo, layout X-ray.
- Right-click Inspect with DevForge, a system theme and an overflow menu.

### Fixed
- Ctrl+Shift+U could fail to open the panel; the pick command could be lost.
- The selection outline vanished after picking and did not follow scrolling.
- Custom elements crashed the inspector; failing buttons left unhandled errors.
- Redo after delete failed; undo left `!important` behind; `:hover` emulation wrote invalid CSS.
- Recreating a huge element could freeze the page; a reused XHR mixed up capture records.
- Full-page screenshots hit Chrome's rate limit and repeated sticky headers.
- Data exports could shift values between columns; Settings listed only 12 shortcuts and trapped Tab.
- Each page call needed three injections; now one. Old agents are replaced.
- `minimum_chrome_version` is 116, which `sidePanel.open()` needs.
