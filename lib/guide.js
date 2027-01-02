// Text for the Guide tab. Data only, so a Node test can check it: every tab has a card, the
// sentences stay short, and every button name written as [Name] still exists in the panel code.
// Guide text is for beginners: short sentences, and every term has a one-line meaning in GLOSSARY.
const DFGuide = (() => {
  const WHAT = [
    'DevForge is a toolbox that opens in the side of Chrome, next to the page you are working on.',
    'You can look inside the page, watch its network calls, measure its speed and save parts of it as code.',
    'Everything runs in your browser. There are no accounts and no analytics.',
  ];

  const FIRST_STEPS = [
    'Open a web page you are working on. A local page or your own site is a good start.',
    'Click the DevForge icon in the Chrome toolbar, or press Ctrl+Shift+Y. The panel opens at Home.',
    'Press Ctrl+Shift+U, then click any element on the page. This is called picking.',
    'The panel switches to Inspect. Read the selectors, the size and the styles of what you picked.',
    'Open Export and click [Download everything (ZIP)]. You get the element as code in one ZIP file.',
    'To watch the page talk to its server, open Network and click [Start capture]. Then use the page.',
  ];

  // One card per tab. `steps` are exactly three. A name in [square brackets] is a button or
  // label in the panel. The test fails if the name is no longer in the panel code.
  const CARDS = [
    {
      id: 'home',
      name: 'Home',
      does: 'Shows whether DevForge can work on this page. It also gives one-click starts for common jobs.',
      steps: ['Open DevForge on a web page.', 'Read the status cards at the top.', 'Click a tile to start that job.'],
      cannot: 'It does not change anything by itself.',
    },
    {
      id: 'guide',
      name: 'Guide',
      does: 'This page. It explains each tab in plain words. Type a question and click [Ask the Guide] to see which tabs it is about.',
      steps: ['Read First 5 minutes.', 'Find the card for the tab you want.', 'Click the Open button on the card.'],
      cannot: 'It does not run anything on your page.',
    },
    {
      id: 'inspect',
      name: 'Inspect',
      does: 'Shows what is inside one element: selectors, box model, styles and accessibility facts.',
      steps: ['Click [Pick] in the top bar.', 'Click the element on the page.', 'Read the details. Use [Copy selector] to reuse them. [Classes in CSS files →] shows which rules use its classes.'],
      cannot: 'It cannot see inside a closed shadow DOM or in frames from other sites.',
    },
    {
      id: 'css',
      name: 'CSS',
      does: 'Shows the style rules that apply to the picked element. You can try new values on the live page.',
      steps: ['Pick an element.', 'Type a property and a value.', 'Click [Apply]. Use [Export JSON] to keep your changes.'],
      cannot: 'Your edits change only the open page. They never change the site.',
    },
    {
      id: 'tokens',
      name: 'Tokens',
      does: 'Finds the colours, font sizes, spacing and shadows a page uses. It can also check colour contrast.',
      steps: ['Click [Scan design tokens].', 'Read the colours and sizes it found.', 'Copy them, or download them as CSS variables or JSON.'],
      cannot: 'It reads the page as drawn. It does not read your source files.',
    },
    {
      id: 'network',
      name: 'Network',
      does: 'Records the calls a page makes with fetch, XHR, WebSocket and similar tools. You can mock, delay and replay them. [OpenAPI + types] writes guessed schemas for the JSON it saw. "Other sites this page uses" groups the requests by site.',
      steps: ['Click [Start capture].', 'Use the page, so it makes requests.', 'Click a row to see its headers and body.'],
      cannot: 'It does not list images, scripts or style files that the HTML loads. Calls made before you started are missed.',
    },
    {
      id: 'perf',
      name: 'Perf',
      does: 'Measures how fast the page feels. Each Core Web Vitals number points to the element behind it.',
      steps: ['Open Perf on the page.', 'Use the page, then click [Refresh vitals].', 'Read each number with its element. Use [Export JSON] to keep it.'],
      cannot: 'It measures this page on your computer only. It does not test other devices or slow networks.',
    },
    {
      id: 'mutations',
      name: 'Mutations',
      does: 'Records every change to the page structure, with the old and new values.',
      steps: ['Click [Start tracking].', 'Use the page.', 'Read the timeline. Use the filter to find one element.'],
      cannot: 'It records only while tracking is on.',
    },
    {
      id: 'audit',
      name: 'Audit',
      does: 'Runs checks for accessibility, performance, scripts, responsive layout and unused CSS, only when you ask.',
      steps: ['Open Audit.', 'Click one check, such as [Accessibility].', 'Read the list of issues.'],
      cannot: 'Automatic checks find only some problems. A person still has to test with a keyboard and a screen reader.',
    },
    {
      id: 'security',
      name: 'Security',
      does: 'Looks for common security problems on a site you own, have permission to test, or run locally. It can also draft a CSP policy and integrity tags. Download a [.sarif] file for code scanning tools, and see the findings grouped by OWASP ASVS chapter.',
      steps: ['Open Security on one of those sites.', 'Choose a scan level and click [Start scan].', 'Read the findings. Click [Check again] on one after you fix it.'],
      cannot: 'It cannot test your server, your TLS setup or log-in strength. It never attacks the site.',
    },
    {
      id: 'owner',
      name: 'Owner',
      does: 'Lets you protect the detailed scan record with a passphrase you choose. It is optional. While it is unlocked, Export can seal an encrypted ZIP with it, and that file opens with the same passphrase.',
      steps: ['Click [Set up Owner mode].', 'Pick a strong passphrase of at least 12 characters.', 'Unlock it when you want to read sealed data.'],
      cannot: 'A forgotten passphrase cannot be recovered. It never raises a scan limit.',
    },
    {
      id: 'storage',
      name: 'Storage',
      does: 'Shows and edits what the page keeps in your browser: localStorage, sessionStorage and cookies that scripts can read. It also browses IndexedDB and Cache Storage, and unregisters service workers.',
      steps: ['Open Storage.', 'Click [Edit] on a row and change it.', 'Use [Delete] to remove it, or [Export] to save a copy.'],
      cannot: 'It cannot read HttpOnly cookies. Browsers hide them from extensions.',
    },
    {
      id: 'data',
      name: 'Data',
      does: 'Pulls links, images, tables, forms and headings out of the page into CSV, JSON, Markdown or HTML.',
      steps: ['Open Data.', 'Choose what to pull, such as Links or Tables.', 'Download the result, or click [Save to workspace].'],
      cannot: 'It reads only what is on the page right now.',
    },
    {
      id: 'export',
      name: 'Export',
      does: 'Saves the picked part of a page as a ZIP. The ZIP holds HTML, CSS, scripts, images and a README. It can also write component code, page bundles and screenshots. Tick [capture 3 widths] to see the part at 360, 768 and 1280 pixels. Press [Start watching for late resources] first to keep scripts and styles that load later. Pick two ZIPs under [Compare two exports] to see what changed.',
      steps: ['Pick an element.', 'Open Export and choose [Selected part] or [Page bundle].', 'Click [Download everything (ZIP)] or [Generate component (ZIP)].'],
      cannot: 'It cannot save server code. It cannot list the click handlers that scripts add after the page loads.',
    },
    {
      id: 'sources',
      name: 'Sources',
      does: 'Lists the files this page is made of as a tree: the page and each frame in it, then sites, folders and files. Code written inside the page is under Inline. Each file shows its type, size and status. A click on a file opens its code, to read and copy. [Pretty print] puts minified code on lines of its own. Original sources (maps) lists the files the code was made from, such as TypeScript or SCSS, when the site gives them. They stay listed while you look at another browser tab. An open file can be saved as the server sent it or pretty-printed, or copied. A folder, or everything, can be saved as a ZIP, or kept in the Workspace. [Search] looks for a text or a pattern in all files at once and lists every place, by file and line. The results can be saved. [Classes of the selected element] lists, for the element picked in Inspect, each place where a CSS file uses one of its classes. [Keep this load as A] remembers the files as they are now. Load the page again and click [Compare with A]. It lists the files that changed, are new, are gone or stayed the same. Open a changed file and click [Show changes] to see its changed lines. An open file has its own Find in this file. Its Notes line opens. It says what looks like a secret and on which line, and a click marks that place in the code. It says whether the file has a source map, and which packages are on the page in more than one copy. [Read again] adds what the page loaded since.',
      steps: ['Open Sources and find a file: open its folder, or type part of its name. To find a text in all files, type it in the search field, click [Search], then click a result.', 'Click a file to see its code. Tick [Pretty print] when it is minified. [← Files] goes back to the list. For the original files, open Original sources (maps) and click the first line in it.', 'To keep the code, click [Save as served] or [Save pretty-printed] in the file. For many files, click a folder in the list and then the button with its name, or [Save all as ZIP]. To keep them in the Workspace instead, choose Workspace next to Save to first.'],
      cannot: 'It cannot read browser pages, such as a new tab, the Web Store or chrome://extensions. Browsers hide the size and status of many files from other sites. The size of a file that has not changed since your last visit is unknown too. A frame of a site that is not on your list in Settings → Site access is not read. Pictures, fonts and other files that are not text show their facts only. A file over 8 MB does not open, but can be saved. A file over 25 MB is not saved, and a ZIP holds at most 1,500 downloaded files and 150 MB. The Workspace takes only code and text, at most 10 MB at once. Search reads only files that are text and at most 8 MB, original files only after they were read, and lists the first 5,000 results. It gives up on a file after 5 seconds, and waits for a click after 50 MB. The places of a class are in CSS files and style blocks, and in original CSS, SCSS and Less files after they were read. Rules that scripts add to the page are in no file, and a name put together in SCSS, such as &-name, is not found. Of one class at most 100 places a file are listed. A load kept as A is for one tab and one address. It is in the memory of the panel only, and goes when that tab or the panel is closed. At most 50 MB of it are kept. The older A stays until a new one is complete. Both count for the 50 MB. Files over 200,000 lines are not compared line by line. Minified code is compared after pretty print, so the line numbers are other ones. The files are fetched again for A and for the comparison, so it compares what the server gave at those two moments. Pictures, fonts, sound and video are compared by address, size and status only. Files with another hash in their name are paired only when one file fits. The Secrets check of a very big ZIP can freeze the panel for a few seconds. DevForge looks for original files only after you click the Look in line. They go when the page goes to another address or its tab closes. When many tabs have them, those left longest ago go first. A ZIP has original files only when they were read before, or when you save their folder. Files of other sites are read without your cookies. Without [Wrap], long lines are shown in pieces of 2,000 characters, marked ↪; copying gives the real line. Pretty print changes the line numbers, and code it cannot lay out safely stays as it came. The notes find secrets by their shape, so they can miss one or name something harmless. Packages are compared only in source maps that were read. Many sites have no source maps. A script or map over 25 MB is not read, and after 50 MB of maps each other one waits for a click.',
    },
    {
      id: 'site',
      name: 'Site',
      does: 'Detects what the site is built with and saves the files the page uses as a ZIP. [Mirror this site (ZIP)] copies up to 50 pages of the same site, one page a second. For sites built in the browser, it can let each page\'s scripts run first. Under [Bundle analysis] it shows which original files make up each script, and which packages appear twice.',
      steps: ['Click [Scan this page].', 'Check the list of files.', 'Click [Download all site code].'],
      cannot: 'It never downloads private or local addresses. It stops at 1,500 files or 150 MB. The mirror skips pages that robots.txt asks crawlers to leave alone.',
    },
    {
      id: 'recreate',
      name: 'Recreate',
      does: 'Rebuilds an element from its computed styles, then adjusts the copy until its layout matches.',
      steps: ['Pick an element.', 'Click [Recreate & compare].', 'Click [Download ZIP + report] or [Save to workspace].'],
      cannot: 'It rebuilds the look. It does not copy the original code.',
    },
    {
      id: 'proto',
      name: 'Prototype',
      does: 'Lets you try new styles on the live page with a visual dashboard or with code.',
      steps: ['Click [Analyse page and selection].', 'Change a style, then click [Apply (Ctrl+Enter)].', 'Click [Reset page] to undo everything.'],
      cannot: 'Your changes affect only your open tab. They never reach the site.',
    },
    {
      id: 'build',
      name: 'Builder',
      does: "Adds ready-made sections to the open page, such as a hero, pricing or a footer. You see them at once, in the site's own font and colours, and can move, copy, hide, restyle or edit them. Undo takes back any change. Save a section to the Workspace to place it again later, or download them all as HTML, React, Vue or Web Component code.",
      steps: ['Choose a section and click [Place on page].', 'Point at the page. A blue line shows where it goes. Click to place it.', 'Check it with [Preview at 3 widths], then keep the code with [Copy HTML and CSS].'],
      cannot: 'The sections live only in your open tab. A reload removes them, and the site never sees them.',
    },
    {
      id: 'compare',
      name: 'Compare',
      does: 'Takes two snapshots of a page and shows what changed between them. Use the same page before and after a change, or two different addresses. A snapshot saved to a file can be compared on another day. It compares the text, links, images, the styles of the main elements, the colours and fonts, the load times and a screenshot.',
      steps: ['Open the page and click [Take A from this tab].', 'Change the page or open another address, then click [Take B from this tab].', 'Click [Compare A and B], then [Save Markdown] or [Save JSON].'],
      cannot: 'Snapshots are taken in your open tab. [Open and take B] opens the address in that same tab. Snapshots stay until you click [Clear both] or close the browser. To keep one longer, use [Save A to a file], and later [Load A from a file].',
    },
    {
      id: 'play',
      name: 'Playground',
      does: 'A scratchpad for HTML, CSS and JavaScript. It runs in a sealed page.',
      steps: ['Type your code.', 'Click [Run].', 'Use [Beautify] to tidy it or [Save] to keep it.'],
      cannot: 'The sealed page cannot use DevForge features or read your open page.',
    },
    {
      id: 'auto',
      name: 'Automate',
      does: 'Records the steps you do on a page and replays them. Workflows are stored as JSON and can be saved as a Playwright or Cypress test.',
      steps: ['Click [Start recording] and do the steps.', 'Click [Stop & import].', 'Click [▶ Run] to replay them.'],
      cannot: 'Passwords are never recorded. A page that navigates away can interrupt a run.',
    },
    {
      id: 'ai',
      name: 'AI',
      does: 'Answers a question about the picked element or the whole page on this computer, or builds a prompt for the AI chat you already use.',
      steps: ['Pick an element. Type a question and click [Ask], or click a question about the whole page, such as [What are the slowest network requests?].', 'Read the prompt. Click [Copy only], or [Copy & open] to open the chat site too.', 'Paste the reply back and click [Validate reply].'],
      cannot: 'It needs no API key and cannot read the chat. [Copy & open] opens the chat site; you paste the prompt there yourself.',
    },
    {
      id: 'work',
      name: 'Workspace',
      does: 'Keeps what you save from other tabs, such as elements, screenshots, workflows and the files of a page, in projects.',
      steps: ['Click [Create] to make a project.', 'Use [Save to workspace] in other tabs.', 'Click [Open] on an item to see it again. Files from Sources can be read there and saved as a ZIP.'],
      cannot: 'An item over 25 MB is not saved. One that an older version saved is not listed. A line says how many there are, and there you can [Download] or [Delete] them. Items are not encrypted unless you turn on Owner mode encryption.',
    },
    {
      id: 'settings',
      name: 'Settings',
      does: 'Changes the theme and density, which sites DevForge may work on, shortcuts and automatic clean-up. You can also choose to open the panel at the last tab instead of Home. The About card shows the version. It also keeps a list of the sites DevForge worked on, which you can clear. The list is not saved: it is cleared when you close the browser. [Save settings to a file] keeps your settings to load on another computer.',
      steps: ['Open Settings.', 'Click [Allow the current site] to add the site you are on.', 'Click a shortcut box and press the keys you want.'],
      cannot: 'The two Chrome shortcuts change at chrome://extensions/shortcuts, not here.',
    },
  ];

  const PROBLEMS = [
    { q: 'DevForge says it cannot run on this tab.', a: 'Chrome does not let extensions run on some pages, such as chrome:// pages. Open a normal web page. For a local file, switch on Allow access to file URLs in chrome://extensions.' },
    { q: 'DevForge says it has no access to this tab.', a: 'Chrome site access for DevForge is set to On click or to some sites. Click the DevForge toolbar icon while the tab is in front, or set Site access to On all sites in chrome://extensions.' },
    { q: 'DevForge says the site is not on my list.', a: 'You limited DevForge to chosen sites. Open Settings and click [Allow the current site], or allow all sites again.' },
    { q: 'Network shows nothing.', a: 'Capture records only after you click [Start capture]. Click it, then use the page. To catch the first requests too, tick [From page start] in the Network tab.' },
    { q: 'Network shows a warning that the page replaced built-in functions.', a: 'A script on the page changed functions such as fetch before DevForge started. Tick [From page start] in the Network tab and reload the page, so capture starts first.' },
    { q: 'The Security scan will not start on a public site.', a: 'You must confirm that you own the site or have permission to test it. The confirmation lasts until you close the browser.' },
    { q: 'My Export has no preview picture.', a: 'The picture needs the tab to stay visible for a moment. Keep the tab in front while the export runs.' },
    { q: 'The Site ZIP is missing some files.', a: 'Open _devforge/report.json in the ZIP. It lists every file that was saved, failed or skipped, and why.' },
    { q: 'A Secrets check window opened before my export.', a: 'DevForge found text that looks like a password, key or token. The window lists the kind, file and line. Choose [Mask them] to replace the values, [Keep, with a warning] to save them with a note, or [Cancel] to save nothing.' },
    { q: 'A message says some saved data was ignored.', a: 'DevForge checks what it saved before it uses it. It replaced a damaged setting with the default, or left out a damaged record. Open Settings and read Stored data for the list. Nothing else is lost.' },
    { q: 'My selected element is gone.', a: 'The selection is cleared when the page reloads, opens another address or you switch tabs. A link to a part of the same page (an address ending in #something) keeps it. Pick the element again.' },
    { q: 'Some tabs are hidden.', a: 'The panel is too narrow for every tab. Use the menu button at the end of the tab bar, or make the panel wider.' },
  ];

  const PRIVACY = [
    'DevForge has no accounts, servers or analytics.',
    'Your settings and Network rules stay in Chrome storage on this computer.',
    'Workspace items and saved security reports stay in this browser, in IndexedDB.',
    'Downloads for Export and Site come from the sites that serve those files. They are not sent anywhere else.',
    'The AI tab sends nothing until you click. [Copy only] stays on your computer.',
    '[Copy & open] copies the prompt and opens the AI site. The site gets the prompt only when you paste it and send it.',
    'Saved security reports describe a site’s weak points. Treat them like any sensitive file.',
  ];

  const SHORTCUTS = [
    { keys: 'Ctrl+Shift+Y', does: 'Open DevForge (Cmd+Shift+Y on a Mac).' },
    { keys: 'Ctrl+Shift+U', does: 'Pick an element on the page (Cmd+Shift+U on a Mac).' },
    { keys: 'Ctrl+K', does: 'Open the command palette (Cmd+K on a Mac). Type to find any action, or a part of a tab to jump to.' },
    { keys: 'Esc', does: 'Cancel picking, or close the palette.' },
    { keys: 'Ctrl+Enter', does: 'Apply your change in the Prototype tab.' },
  ];

  const GLOSSARY = [
    { term: 'DOM', meaning: 'The page as the browser holds it, a tree of elements.' },
    { term: 'CSS', meaning: 'The rules that set how elements look.' },
    { term: 'Selector', meaning: 'A short text that points to an element, such as #menu.' },
    { term: 'Element', meaning: 'One piece of the page, such as a button or a heading.' },
    { term: 'Shadow DOM', meaning: 'A hidden part inside an element, which DevForge cannot read if it is closed.' },
    { term: 'Request', meaning: 'A message a page sends to a server to get or send data.' },
    { term: 'fetch / XHR', meaning: 'Two ways a page sends a request from its scripts.' },
    { term: 'WebSocket', meaning: 'A connection that stays open so a page and a server can talk at any time.' },
    { term: 'Header', meaning: 'Extra information that travels with a request or a reply.' },
    { term: 'HAR', meaning: 'A file format that stores a list of network requests.' },
    { term: 'Mock', meaning: 'A fake reply that you set, so you can test without the real server.' },
    { term: 'Core Web Vitals', meaning: 'Three numbers about speed and stability: LCP, CLS and INP.' },
    { term: 'LCP', meaning: 'How long the biggest visible item takes to show.' },
    { term: 'CLS', meaning: 'How much the page layout jumps while it loads.' },
    { term: 'INP', meaning: 'How fast the page reacts when you click or type.' },
    { term: 'Accessibility', meaning: 'How well people with different needs can use the page.' },
    { term: 'Contrast', meaning: 'How different a text colour is from its background.' },
    { term: 'Design token', meaning: 'A named value, such as a brand colour, that a design reuses.' },
    { term: 'Cookie', meaning: 'A small piece of data a site keeps in your browser.' },
    { term: 'HttpOnly', meaning: 'A cookie flag that hides the cookie from page scripts.' },
    { term: 'localStorage', meaning: 'Browser storage that a page keeps until it is cleared.' },
    { term: 'sessionStorage', meaning: 'Browser storage that is cleared when the tab closes.' },
    { term: 'IndexedDB', meaning: 'A bigger database that a page can keep in your browser.' },
    { term: 'Source map', meaning: 'A file that links shipped code back to the original source.' },
    { term: 'TLS', meaning: 'The lock that keeps a web connection private.' },
    { term: 'Finding', meaning: 'One thing the Security tab reports, with its evidence and a fix.' },
    { term: 'Owner mode', meaning: 'An optional passphrase that protects sealed scan data.' },
    { term: 'Workspace', meaning: 'Your saved items, grouped in projects.' },
    { term: 'ZIP', meaning: 'One file that holds many files.' },
    { term: 'JSON', meaning: 'A plain text format for data.' },
    { term: 'API', meaning: 'The way one program asks another for data.' },
    { term: 'Side panel', meaning: 'The strip at the side of Chrome where DevForge lives.' },
  ];

  // Terms that need a GLOSSARY entry when a guide text uses them.
  const JARGON = ['DOM', 'CSS', 'HAR', 'JSON', 'API', 'TLS', 'LCP', 'CLS', 'INP', 'XHR', 'WebSocket', 'IndexedDB', 'localStorage', 'sessionStorage', 'HttpOnly', 'Core Web Vitals', 'source map', 'shadow DOM', 'design token', 'cookie'];

  const sentences = (text) =>
    String(text)
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  const words = (s) => s.split(/\s+/).filter(Boolean);

  // Every guide text except the glossary meanings, for the reading checks.
  function allText() {
    const out = [...WHAT, ...FIRST_STEPS, ...PRIVACY];
    for (const c of CARDS) out.push(c.does, ...c.steps, c.cannot);
    for (const p of PROBLEMS) out.push(p.q, p.a);
    for (const s of SHORTCUTS) out.push(s.does);
    return out;
  }

  function readingStats(texts = allText()) {
    let count = 0;
    let total = 0;
    let longest = 0;
    for (const t of texts) {
      for (const s of sentences(t)) {
        const n = words(s).length;
        count++;
        total += n;
        longest = Math.max(longest, n);
      }
    }
    return { sentences: count, words: total, average: count ? total / count : 0, longest };
  }

  // [Name] marks a panel label in running text. Split it so the panel can draw it as a label.
  function parts(text) {
    const out = [];
    let last = 0;
    for (const m of String(text).matchAll(/\[([^\]]+)\]/g)) {
      if (m.index > last) out.push({ text: text.slice(last, m.index) });
      out.push({ label: m[1] });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last) });
    return out;
  }

  const labels = () => [...new Set(allText().flatMap((t) => [...t.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1])))];

  return { WHAT, FIRST_STEPS, CARDS, PROBLEMS, PRIVACY, SHORTCUTS, GLOSSARY, JARGON, sentences, readingStats, allText, parts, labels };
})();
if (typeof module !== 'undefined') module.exports = DFGuide;
